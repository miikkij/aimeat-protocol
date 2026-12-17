// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/auth/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-auth.js (with a per-node config prelude).
"use strict";
(() => {
  // src/static/sdk-libs/auth/crypto.js
  async function importEd25519Key(privateKeyBase64) {
    const privBytes = Uint8Array.from(atob(privateKeyBase64), (c) => c.charCodeAt(0));
    const pkcs8Prefix = new Uint8Array([48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32]);
    const pkcs8 = new Uint8Array(pkcs8Prefix.length + privBytes.length);
    pkcs8.set(pkcs8Prefix);
    pkcs8.set(privBytes, pkcs8Prefix.length);
    const cryptoKey = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", false, ["sign"]);
    privBytes.fill(0);
    pkcs8.fill(0);
    return cryptoKey;
  }
  function isCryptoKey(value) {
    if (!value || typeof value !== "object") return false;
    if (typeof CryptoKey !== "undefined" && value instanceof CryptoKey) return true;
    return Object.prototype.toString.call(value) === "[object CryptoKey]";
  }
  async function sign(keyOrB64, message) {
    let key = keyOrB64;
    if (typeof keyOrB64 === "string") {
      key = await importEd25519Key(keyOrB64);
    }
    if (!isCryptoKey(key)) {
      throw new Error("AIMEAT signing key is missing or invalid. Please sign in again.");
    }
    const msgBytes = new TextEncoder().encode(message);
    const sigBytes = await crypto.subtle.sign("Ed25519", key, msgBytes);
    return btoa(String.fromCharCode(...new Uint8Array(sigBytes)));
  }
  var KEY_DB_NAME = "aimeat_keys";
  var KEY_STORE_NAME = "cryptokeys";
  function openKeyDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(KEY_DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(KEY_STORE_NAME);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function storeKey(name, cryptoKey) {
    const db = (
      /** @type {IDBDatabase} */
      await openKeyDB()
    );
    return new Promise((resolve, reject) => {
      const tx = db.transaction(KEY_STORE_NAME, "readwrite");
      tx.objectStore(KEY_STORE_NAME).put(cryptoKey, name);
      tx.oncomplete = () => {
        db.close();
        resolve(void 0);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }
  async function loadKey(name) {
    const db = (
      /** @type {IDBDatabase} */
      await openKeyDB()
    );
    return new Promise((resolve) => {
      const tx = db.transaction(KEY_STORE_NAME, "readonly");
      const req = tx.objectStore(KEY_STORE_NAME).get(name);
      req.onsuccess = () => {
        db.close();
        resolve(req.result || null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  }
  async function deleteKey(name) {
    try {
      const db = (
        /** @type {IDBDatabase} */
        await openKeyDB()
      );
      return new Promise((resolve) => {
        const tx = db.transaction(KEY_STORE_NAME, "readwrite");
        tx.objectStore(KEY_STORE_NAME).delete(name);
        tx.oncomplete = () => {
          db.close();
          resolve(void 0);
        };
        tx.onerror = () => {
          db.close();
          resolve(void 0);
        };
      });
    } catch {
    }
  }
  async function migrateKeysToIndexedDB() {
    try {
      const session = load("session");
      if (session && session.privateKey) {
        const cryptoKey = await importEd25519Key(session.privateKey);
        await storeKey("agent_key", cryptoKey);
        delete session.privateKey;
        save("session", session);
      }
      const ownerKey = load("owner_key");
      if (typeof ownerKey === "string" && ownerKey.length > 0) {
        const cryptoKey = await importEd25519Key(ownerKey);
        await storeKey("owner_key", cryptoKey);
        remove("owner_key");
      }
    } catch (e) {
      console.warn("AIMEAT: Key migration to IndexedDB failed, falling back to localStorage", e);
    }
  }
  var STORAGE_PREFIX = "aimeat_";
  function save(key, value) {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch {
    }
  }
  function load(key) {
    try {
      const v = localStorage.getItem(STORAGE_PREFIX + key);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  }
  function remove(key) {
    try {
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {
    }
  }
  function parseJwt(token) {
    try {
      const parts = token.split(".");
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
      return payload;
    } catch {
      return null;
    }
  }
  function isExpired(jwt) {
    const payload = parseJwt(jwt);
    if (!payload || !payload.exp) return true;
    return Date.now() / 1e3 > payload.exp - 60;
  }

  // src/static/sdk-libs/_core/config.js
  function cfg() {
    return window.__AIMEAT_SDK_CFG__ || { nodeId: "", baseUrl: "" };
  }
  function resolveNodeUrl() {
    const meta = document.querySelector('meta[name="aimeat-node"]');
    if (meta) return (meta.getAttribute("content") || "").replace(/\/$/, "");
    if (location.protocol === "http:" || location.protocol === "https:") return location.origin;
    if (typeof self !== "undefined" && typeof self.origin === "string" && self.origin.indexOf("http") === 0) {
      return self.origin;
    }
    return cfg().baseUrl;
  }
  var NODE_URL = resolveNodeUrl();
  var APEX_URL = cfg().baseUrl;
  var NODE_ID = cfg().nodeId;
  var HEARTBEAT_MS = cfg().heartbeatMs || 3e4;

  // src/static/sdk-libs/auth/config.js
  var APP_DEFAULT_SCOPES = "memory:read memory:write storage:read storage:write";
  function appDeclaredScopes() {
    try {
      var m = document.querySelector('meta[name="aimeat-scopes"]');
      var c = m && m.getAttribute("content");
      if (c && c.trim()) return c.trim().replace(/\s+/g, " ");
    } catch {
    }
    return APP_DEFAULT_SCOPES;
  }
  var AUTH_PROVIDERS = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.providers || [];
  var EMAIL_REQUIRED = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.emailRequired);
  var EMAIL_LOGIN = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.emailLogin);
  var LINK_FIRST = EMAIL_LOGIN && !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.linkFirst);
  var USAGE_WATCH = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.usageWatch);
  var PASSWORD_SIGN_IN = (function() {
    var v = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.passwordSignIn;
    return v === "off" || v === "operators" ? v : "on";
  })();
  function signInText(kind, lang) {
    var texts = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.signInTexts;
    var byLang = texts && texts[kind];
    var v = byLang && byLang[String(lang || "").slice(0, 2).toLowerCase()];
    return typeof v === "string" ? v : "";
  }
  var SIGN_IN_BAND = (function() {
    var b = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.signInBand;
    if (!b) return null;
    var hex = /^#[0-9A-Fa-f]{6}$/;
    var text = typeof b.text === "string" ? b.text.trim().slice(0, 24) : "";
    var path = typeof b.image === "string" && /^\/(?!\/)[^\s\\"'<>]{1,499}$/.test(b.image) ? b.image : "";
    if (!text && !path) return null;
    return {
      text,
      background: typeof b.background === "string" && hex.test(b.background) ? b.background : "#1A1A2E",
      color: typeof b.color === "string" && hex.test(b.color) ? b.color : "#FFFFFF",
      image: path ? NODE_URL.replace(/\/+$/, "") + path : ""
    };
  })();
  var OPERATOR_CONTACT = (function() {
    var v = window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.operatorContact;
    return typeof v === "string" && /^[^\s@<>"]+@[^\s@<>"]+$/.test(v) ? v : "";
  })();
  var PROVIDER_ICONS = {
    google: '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>',
    entra: '<svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" fill="#F25022"/><rect x="11" y="1" width="9" height="9" fill="#7FBA00"/><rect x="1" y="11" width="9" height="9" fill="#00A4EF"/><rect x="11" y="11" width="9" height="9" fill="#FFB900"/></svg>',
    casdoor: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" fill="#4757F6"/><circle cx="14" cy="11" r="1.6" fill="#fff"/><rect x="13.2" y="11.5" width="1.6" height="4" fill="#fff"/></svg>'
  };

  // src/static/sdk-libs/auth/events.js
  var listeners = {};
  function emit(event, data, meta) {
    (listeners[event] || []).forEach((fn) => fn(data, meta));
  }
  function on(event, fn) {
    if (!listeners[event]) listeners[event] = [];
    listeners[event].push(fn);
  }
  function off(event, fn) {
    if (!listeners[event]) return;
    listeners[event] = listeners[event].filter((f) => f !== fn);
  }

  // src/static/sdk-libs/auth/session-ui.js
  var ui = { showLoginModal: null, mountPill: null };
  function provideSessionUi(parts) {
    ui.showLoginModal = parts.showLoginModal;
    ui.mountPill = parts.mountPill;
  }
  function missing(name) {
    return new Error("[aimeat-auth] " + name + " was called before auth.js registered it in session-ui.js. Import auth from ./auth.js.");
  }
  function showLoginModal(opts, renderBtn, onClosed) {
    if (!ui.showLoginModal) throw missing("showLoginModal");
    return ui.showLoginModal(opts, renderBtn, onClosed);
  }
  function mountPill(auth2, selector, opts) {
    if (!ui.mountPill) throw missing("mountPill");
    return ui.mountPill(auth2, selector, opts);
  }

  // src/static/sdk-libs/auth/pkce.js
  function b64url(buf) {
    var bytes = new Uint8Array(buf), s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  async function pkce() {
    var verifier = b64url(crypto.getRandomValues(new Uint8Array(32)).buffer);
    if (crypto.subtle && crypto.subtle.digest) {
      var digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      return { verifier, challenge: b64url(digest), method: "S256" };
    }
    return { verifier, challenge: verifier, method: "plain" };
  }

  // src/static/sdk-libs/auth/app-frame.js
  function inIsolatedFrame() {
    try {
      var f = (
        /** @type {any} */
        window.__AIMEAT_FRAME__
      );
      return !!(f && f.host) && window.parent !== window;
    } catch {
      return false;
    }
  }
  var sequence = 0;
  function frameHost() {
    var named = (
      /** @type {any} */
      window.__AIMEAT_FRAME__
    );
    return {
      host: named && typeof named.origin === "string" && named.origin || location.protocol + "//" + location.host,
      secret: named && typeof named.secret === "string" && named.secret || ""
    };
  }
  function postToFrameHost(message, timeoutMs, accept) {
    return new Promise(function(resolve) {
      var at = frameHost();
      var channel = new MessageChannel();
      var timer = null;
      function done(value) {
        if (timer) clearTimeout(timer);
        try {
          channel.port1.close();
        } catch {
        }
        resolve(value);
      }
      channel.port1.onmessage = function(e) {
        var d = e.data || {};
        if (accept && !accept(d)) return;
        done(d);
      };
      if (timeoutMs) timer = setTimeout(function() {
        done(null);
      }, timeoutMs);
      try {
        window.parent.postMessage(Object.assign({}, message, { secret: at.secret }), at.host, [channel.port2]);
      } catch {
        done(null);
      }
    });
  }
  function parentAuth(timeoutMs) {
    var pick = function(d) {
      return d && d.type === "aimeat-auth" && d.jwt ? { jwt: String(d.jwt), nodeUrl: d.nodeUrl ? String(d.nodeUrl) : "" } : null;
    };
    if (inIsolatedFrame()) {
      return postToFrameHost({ type: "aimeat-request-auth" }, timeoutMs, function(d) {
        return d.type === "aimeat-auth";
      }).then(pick);
    }
    return new Promise(function(resolve) {
      var timer = setTimeout(function() {
        window.removeEventListener("message", onMessage);
        resolve(null);
      }, timeoutMs);
      function onMessage(e) {
        if (e.source !== window.parent || !e.data || e.data.type !== "aimeat-auth") return;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(pick(e.data));
      }
      window.addEventListener("message", onMessage);
      window.parent.postMessage({ type: "aimeat-request-auth" }, "*");
    });
  }
  function askFrameHost(op, payload, timeoutMs) {
    var id = "f" + ++sequence + "-" + Math.random().toString(36).slice(2);
    var request = Object.assign({}, payload || {}, { type: "aimeat_frame_req", id, op });
    return postToFrameHost(request, timeoutMs, function(d) {
      return d.type === "aimeat_frame_res" && d.id === id;
    }).then(function(d) {
      return d && d.result !== void 0 ? d.result : null;
    });
  }

  // src/static/sdk-libs/_core/lang.js
  var LANG_KEY = "aimeat-lang";
  var LANG_CHOSEN_KEY = "aimeat-lang-chosen";
  var COOKIE_MAX_AGE = 31536e3;
  function readLocales(opts) {
    let list = opts && Array.isArray(opts.locales) ? opts.locales : null;
    if (!list) {
      try {
        const m = (
          /** @type {HTMLMetaElement|null} */
          document.querySelector('meta[name="aimeat-locales"]')
        );
        if (m && m.content) list = m.content.split(/[\s,]+/);
      } catch {
      }
    }
    if (!list) return [];
    const seen = {};
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const c = String(list[i] || "").trim().toLowerCase();
      if (/^[a-z]{2}$/.test(c) && !seen[c]) {
        seen[c] = 1;
        out.push(c);
      }
    }
    return out.length > 1 ? out : [];
  }
  function servedPageLang() {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
    const m = (
      /** @type {HTMLMetaElement|null} */
      document.querySelector('meta[name="aimeat-page-lang"]')
    );
    const code = m && m.content ? m.content.trim().toLowerCase() : "";
    return /^[a-z]{2}$/.test(code) ? code : null;
  }
  function declaredDefaultLang() {
    if (typeof document === "undefined" || typeof document.querySelector !== "function") return null;
    const m = (
      /** @type {HTMLMetaElement|null} */
      document.querySelector('meta[name="aimeat-default-lang"]')
    );
    const code = m && m.content ? m.content.trim().toLowerCase() : "";
    return /^[a-z]{2}$/.test(code) ? code : null;
  }
  function readLang(locales) {
    const list = Array.isArray(locales) ? locales : null;
    const pick = list ? function(v) {
      return v && list.indexOf(v) >= 0 ? v : null;
    } : function(v) {
      return v ? String(v).slice(0, 2) : null;
    };
    const served = pick(servedPageLang());
    if (served) return served;
    try {
      const u = pick(new URLSearchParams(location.search).get("lang"));
      if (u) return u;
      const s = pick(localStorage.getItem(LANG_KEY));
      if (s) return s;
      const c = document.cookie.match(/(?:^|;\s*)aimeat-lang=([a-z]{2})(?:;|$)/);
      const cv = c ? pick(c[1]) : null;
      if (cv) return cv;
    } catch {
    }
    const declared = pick(declaredDefaultLang());
    if (declared) return declared;
    const cfg2 = typeof window !== "undefined" ? window.__AIMEAT_SDK_CFG__ : void 0;
    const node = pick(cfg2 && cfg2.defaultLocale);
    if (node) return node;
    let nav = null;
    try {
      nav = pick(String(navigator.language || "").slice(0, 2).toLowerCase());
    } catch {
    }
    if (nav) return nav;
    return list ? list[0] : "en";
  }
  function writeLang(lang) {
    const keep = ";path=/;max-age=" + COOKIE_MAX_AGE + ";SameSite=Lax";
    try {
      document.cookie = LANG_KEY + "=" + lang + keep;
      document.cookie = LANG_CHOSEN_KEY + "=1" + keep;
      localStorage.setItem(LANG_KEY, lang);
      localStorage.setItem(LANG_CHOSEN_KEY, "1");
    } catch {
    }
  }

  // src/static/sdk-libs/auth/app-origin.js
  function isAppOrigin() {
    if (inIsolatedFrame()) return true;
    try {
      return location.origin !== new URL(APEX_URL).origin;
    } catch {
      return false;
    }
  }
  function appScopeDrift(session) {
    if (!session || !session._appOrigin || !session.jwt) return [];
    var have = (parseJwt(session.jwt) || {}).scopes || [];
    return appDeclaredScopes().split(" ").filter(function(s) {
      return s && have.indexOf(s) < 0;
    });
  }
  function silentAppToken() {
    if (inIsolatedFrame()) return askFrameHost("login", { scope: appDeclaredScopes() }, 8e3);
    return new Promise(function(resolve) {
      var apexOrigin;
      try {
        apexOrigin = new URL(APEX_URL).origin;
      } catch {
        resolve(null);
        return;
      }
      if (location.origin === apexOrigin) {
        resolve(null);
        return;
      }
      var settled = false, iframe = null, timer = null;
      function finish(v) {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", onMsg);
        if (timer) clearTimeout(timer);
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
        resolve(v);
      }
      function onMsg(e) {
        if (e.origin !== apexOrigin) return;
        var d = e.data || {};
        if (d.type !== "aimeat_app_login") return;
        finish(d.result || null);
      }
      window.addEventListener("message", onMsg);
      iframe = document.createElement("iframe");
      iframe.style.display = "none";
      iframe.setAttribute("aria-hidden", "true");
      iframe.src = apexOrigin + "/app-silent.html?scope=" + encodeURIComponent(appDeclaredScopes());
      (document.body || document.documentElement).appendChild(iframe);
      timer = setTimeout(function() {
        finish(null);
      }, 8e3);
    });
  }
  function reportUngrantableScopes(r) {
    try {
      console.error("[aimeat-auth] Nobody can sign in to " + (r.app || "this app") + ': its <meta name="aimeat-scopes"> asks for ' + (r.unknown ? r.unknown : "a scope") + ", which this node cannot grant, and one such scope refuses the whole sign-in. Take the scopes from GET /v1/app-grants/scopes and publish the app again.");
    } catch {
    }
  }
  function apexLogout() {
    if (inIsolatedFrame()) return askFrameHost("logout", {}, 8e3).then(function(r) {
      return !!(r && r.ok);
    });
    return new Promise(function(resolve) {
      var apexOrigin;
      try {
        apexOrigin = new URL(APEX_URL).origin;
      } catch {
        resolve(false);
        return;
      }
      if (location.origin === apexOrigin) {
        resolve(false);
        return;
      }
      var settled = false, iframe = null, timer = null;
      function finish(v) {
        if (settled) return;
        settled = true;
        window.removeEventListener("message", onMsg);
        if (timer) clearTimeout(timer);
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
        resolve(v);
      }
      function onMsg(e) {
        if (e.origin !== apexOrigin) return;
        var d = e.data || {};
        if (d.type !== "aimeat_app_logout") return;
        finish(!!(d.result && d.result.ok));
      }
      window.addEventListener("message", onMsg);
      iframe = document.createElement("iframe");
      iframe.style.display = "none";
      iframe.setAttribute("aria-hidden", "true");
      iframe.src = apexOrigin + "/app-silent.html?mode=logout";
      (document.body || document.documentElement).appendChild(iframe);
      timer = setTimeout(function() {
        finish(false);
      }, 8e3);
    });
  }
  async function requestConsentPopup(app, scopeStr, manage, prompt) {
    if (inIsolatedFrame()) {
      return askFrameHost("consent", { scope: scopeStr || appDeclaredScopes(), manage: !!manage, prompt: prompt === "create" ? "create" : "" }, 15 * 60 * 1e3);
    }
    var apexOrigin;
    try {
      apexOrigin = new URL(APEX_URL).origin;
    } catch {
      return null;
    }
    var p = await pkce();
    var state = b64url(crypto.getRandomValues(new Uint8Array(16)).buffer);
    var redirectUri = location.origin + "/";
    var scope = scopeStr || appDeclaredScopes();
    var url = apexOrigin + "/v1/app-grants/authorize?response_type=code&response_mode=web_message" + (manage ? "&manage=1" : "") + (prompt === "create" ? "&prompt=create" : "") + "&lang=" + encodeURIComponent(String(readLang(["en", "fi", "es"]))) + "&app=" + encodeURIComponent(app) + "&scope=" + encodeURIComponent(scope) + "&redirect_uri=" + encodeURIComponent(redirectUri) + "&code_challenge=" + encodeURIComponent(p.challenge) + "&code_challenge_method=" + encodeURIComponent(p.method) + "&state=" + encodeURIComponent(state);
    var w = 460, h = 660;
    var left = window.screen && window.screen.width ? (window.screen.width - w) / 2 : 0;
    var top = window.screen && window.screen.height ? (window.screen.height - h) / 2 : 0;
    var popup = window.open(url, "aimeat_consent", "width=" + w + ",height=" + h + ",left=" + left + ",top=" + top);
    if (!popup) {
      try {
        console.warn("[aimeat-auth] consent popup blocked — app-origin sign-in needs a real user click (user activation). Synthetic/automated clicks cannot open the consent window.");
      } catch {
      }
      emit("popup-blocked", { app });
      return null;
    }
    var msg = await new Promise(function(resolve) {
      var done = false, iv = null;
      function onMsg(e) {
        if (e.origin !== apexOrigin) return;
        var d = e.data || {};
        if (d.type !== "aimeat_app_grant" || d.state !== state) return;
        done = true;
        cleanup();
        resolve(d);
      }
      function cleanup() {
        window.removeEventListener("message", onMsg);
        if (iv) clearInterval(iv);
      }
      window.addEventListener("message", onMsg);
      iv = setInterval(function() {
        if (popup.closed && !done) {
          cleanup();
          resolve(null);
        }
      }, 500);
    });
    if (msg && msg.revoked) return { revoked: true };
    if (!msg || !msg.code) return null;
    try {
      var resp = await fetch(apexOrigin + "/v1/app-grants/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant_type: "authorization_code", code: msg.code, code_verifier: p.verifier, redirect_uri: redirectUri })
      });
      var j = await resp.json();
      return j && j.ok && j.data && j.data.access_token ? j.data : null;
    } catch {
      return null;
    }
  }

  // src/static/sdk-libs/auth/http.js
  async function api(path, opts = {}) {
    const url = NODE_URL + path;
    const headers = { "Content-Type": "application/json", ...opts.headers };
    const resp = await fetch(url, { ...opts, headers });
    const data = await resp.json();
    if (!data.ok) {
      const err = (
        /** @type {Error & { code?: string, details?: unknown, status?: number }} */
        new Error(data.error?.message || "API error")
      );
      err.code = data.error?.code;
      err.details = data.error?.details;
      err.status = resp.status;
      throw err;
    }
    return data;
  }
  async function authApi(path, jwt, opts = {}) {
    return api(path, { ...opts, headers: { ...opts.headers, "Authorization": "Bearer " + jwt } });
  }
  function sessionHeaders(given, jwt, body) {
    const headers = new Headers(given || void 0);
    if (!headers.has("Authorization")) headers.set("Authorization", "Bearer " + jwt);
    if (!headers.has("Content-Type") && (body == null || typeof body === "string")) {
      headers.set("Content-Type", "application/json");
    }
    return headers;
  }

  // src/static/sdk-libs/auth/passkey.js
  function passkeySupported() {
    try {
      return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!(navigator.credentials && navigator.credentials.create && navigator.credentials.get);
    } catch {
      return false;
    }
  }
  function toBuffer(value) {
    var s = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    var raw = atob(s);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes.buffer;
  }
  function toB64u(buffer) {
    var bytes = new Uint8Array(buffer);
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function creationOptions(options) {
    var out = Object.assign({}, options);
    out.challenge = toBuffer(options.challenge);
    out.user = Object.assign({}, options.user, { id: toBuffer(options.user.id) });
    if (Array.isArray(options.excludeCredentials)) {
      out.excludeCredentials = options.excludeCredentials.map(function(c) {
        return Object.assign({}, c, { id: toBuffer(c.id) });
      });
    }
    return out;
  }
  function requestOptions(options) {
    var out = Object.assign({}, options);
    out.challenge = toBuffer(options.challenge);
    if (Array.isArray(options.allowCredentials)) {
      out.allowCredentials = options.allowCredentials.map(function(c) {
        return Object.assign({}, c, { id: toBuffer(c.id) });
      });
    }
    return out;
  }
  function isCancellation(err) {
    var name = err && err.name;
    return name === "NotAllowedError" || name === "AbortError";
  }
  function cancelled() {
    var e = (
      /** @type {Error & { code?: string }} */
      new Error("cancelled")
    );
    e.code = "PASSKEY_CANCELLED";
    return e;
  }
  async function passkeySignIn(username) {
    var started = await api("/v1/ghii/login/passkey/options", {
      method: "POST",
      credentials: "include",
      body: JSON.stringify(username ? { username } : {})
    });
    var assertion;
    try {
      assertion = await navigator.credentials.get({ publicKey: requestOptions(started.data.options) });
    } catch (err) {
      if (isCancellation(err)) throw cancelled();
      throw err;
    }
    if (!assertion) throw cancelled();
    var response = {
      id: assertion.id,
      rawId: toB64u(assertion.rawId),
      type: assertion.type,
      clientExtensionResults: assertion.getClientExtensionResults ? assertion.getClientExtensionResults() : {},
      response: {
        clientDataJSON: toB64u(assertion.response.clientDataJSON),
        authenticatorData: toB64u(assertion.response.authenticatorData),
        signature: toB64u(assertion.response.signature),
        userHandle: assertion.response.userHandle ? toB64u(assertion.response.userHandle) : void 0
      }
    };
    return api("/v1/ghii/login/passkey/verify", {
      method: "POST",
      credentials: "include",
      body: JSON.stringify({ ceremony_id: started.data.ceremony_id, response })
    });
  }
  async function passkeyAdd(jwt, label) {
    var started = await authApi("/v1/ghii/passkeys/register/options", jwt, { method: "POST", body: "{}" });
    var credential;
    try {
      credential = await navigator.credentials.create({ publicKey: creationOptions(started.data.options) });
    } catch (err) {
      if (isCancellation(err)) throw cancelled();
      throw err;
    }
    if (!credential) throw cancelled();
    var response = {
      id: credential.id,
      rawId: toB64u(credential.rawId),
      type: credential.type,
      clientExtensionResults: credential.getClientExtensionResults ? credential.getClientExtensionResults() : {},
      response: {
        clientDataJSON: toB64u(credential.response.clientDataJSON),
        attestationObject: toB64u(credential.response.attestationObject),
        transports: credential.response.getTransports ? credential.response.getTransports() : []
      }
    };
    return authApi("/v1/ghii/passkeys/register/verify", jwt, {
      method: "POST",
      body: JSON.stringify({ ceremony_id: started.data.ceremony_id, response, label: label || "" })
    });
  }

  // src/static/sdk-libs/auth/on-login.js
  function sessionIdentity(session) {
    if (!session) return null;
    return String(session.ghii || session.owner || session.identity || session.gaii || "?");
  }
  function runCallback(name, fn, args) {
    if (typeof fn !== "function") return;
    var report = function(e) {
      try {
        console.error("[aimeat-auth] The page's " + name + " failed. The session is signed in; fix the callback:", e);
      } catch {
      }
    };
    try {
      var result = fn.apply(null, args);
      if (result && typeof result.then === "function") result.then(null, report);
    } catch (e) {
      report(e);
    }
  }
  function reportSession(callbacks, session, restored) {
    var cb = callbacks || {};
    runCallback("onSession", cb.onSession, [session, { restored: !!restored }]);
    if (!restored) runCallback("onLogin", cb.onLogin, [session]);
  }
  function loginWatcher(callbacks, liveSession) {
    var reported = sessionIdentity(liveSession);
    if (liveSession && callbacks && typeof callbacks.onSession === "function") {
      setTimeout(function() {
        if (sessionIdentity(liveSession) === reported) runCallback("onSession", callbacks.onSession, [liveSession, { restored: true }]);
      }, 0);
    }
    return {
      login: function(session, meta) {
        var who = sessionIdentity(session);
        if (!who || who === reported) return;
        reported = who;
        reportSession(callbacks, session, !!(meta && meta.restored));
      },
      logout: function() {
        reported = null;
      }
    };
  }
  function onLoginWhileOpen(callbacks) {
    var cb = callbacks || {};
    if (typeof cb.onLogin !== "function" && typeof cb.onSession !== "function") return function() {
    };
    var done = false;
    function hear(session, meta) {
      if (done || !session) return;
      done = true;
      off("login", hear);
      reportSession(cb, session, !!(meta && meta.restored));
    }
    on("login", hear);
    return function stop() {
      done = true;
      off("login", hear);
    };
  }

  // src/static/sdk-libs/auth/session-hint.js
  function hasSessionHint() {
    try {
      return typeof document !== "undefined" && /(?:^|;\s*)aimeat_session_hint=1(?:;|$)/.test(document.cookie || "");
    } catch (e) {
      console.warn("[aimeat-auth] The cookie could not be read:", e && /** @type {Error} */
      e.message);
      return true;
    }
  }

  // src/static/sdk-libs/auth/last-identity.js
  var KEY = "last_identity";
  var PROBE_MS = 5e3;
  var announced = null;
  var returning = null;
  on("login", function(session) {
    announced = null;
    if (!session || !session.owner || session.gaii) return;
    save(KEY, {
      owner: String(session.owner),
      ghii: String(session.ghii || ""),
      displayName: String(session.displayName || ""),
      at: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  function lastIdentity() {
    const v = load(KEY);
    return v && typeof v.owner === "string" && v.owner ? v : null;
  }
  function forgetLastIdentity() {
    announced = null;
    remove(KEY);
  }
  function offlineIdentity() {
    return announced;
  }
  var probing = null;
  function nodeUnreachable() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve(true);
    if (probing) return probing;
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(function() {
      if (ctl) ctl.abort();
    }, PROBE_MS);
    probing = fetch(NODE_URL + "/v1/build", { method: "HEAD", cache: "no-store", credentials: "omit", mode: "no-cors", signal: ctl ? ctl.signal : void 0 }).then(function() {
      return false;
    }, function() {
      return true;
    }).finally(function() {
      clearTimeout(timer);
      probing = null;
    });
    return probing;
  }
  function settleNoSession(retry, knownDown) {
    const answer = knownDown === true ? Promise.resolve(true) : knownDown && typeof knownDown.then === "function" ? knownDown : nodeUnreachable();
    return answer.then(function(down) {
      if (!down) {
        const stood = !!announced || !!load("session");
        remove("session");
        forgetLastIdentity();
        if (stood) emit("logout");
        return false;
      }
      const who = lastIdentity();
      if (who && !announced) {
        announced = who;
        emit("offline", who);
      }
      if (!returning && typeof window !== "undefined") {
        returning = function() {
          window.removeEventListener(
            "online",
            /** @type {() => void} */
            returning
          );
          returning = null;
          try {
            retry();
          } catch (e) {
            console.warn("[aimeat-auth] The restore after the network returned failed:", e && /** @type {Error} */
            e.message);
          }
        };
        window.addEventListener("online", returning);
      }
      return true;
    });
  }

  // src/static/sdk-libs/auth/generated-password.js
  function generatedPassword() {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    let random = "";
    for (const b of bytes) random += String.fromCharCode(b);
    return "Aa1-" + btoa(random).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  // src/static/sdk-libs/auth/refresh-failure.js
  var RENEW_RETRY_MS = 3e4;
  function refreshFailure(resp, body, unreadable) {
    var message = body && body.error && body.error.message || "Session refresh failed" + (unreadable ? " (HTTP " + resp.status + ", the answer was not JSON)" : "");
    var err = (
      /** @type {Error & { status: number, code: string }} */
      unreadable ? new Error(message, { cause: unreadable }) : new Error(message)
    );
    err.status = resp.status;
    err.code = body && body.error && typeof body.error.code === "string" ? body.error.code : "";
    return err;
  }
  function sessionRefused(err) {
    return !!err && (err.status === 401 || err.status === 403) && typeof err.code === "string" && err.code !== "";
  }

  // src/static/sdk-libs/auth/consent-ask.js
  var ask = null;
  function noteConsentAsk(r) {
    if (!r || r.error !== "consent_required" || r.reason !== "app_updated") return;
    ask = { app: r.app || null, appName: r.app_name || null, added: typeof r.added === "string" ? r.added : "" };
    emit("consent-needed", Object.assign({}, ask));
  }
  function clearConsentAsk() {
    ask = null;
  }
  function pendingConsent() {
    return ask ? Object.assign({}, ask) : null;
  }

  // src/static/sdk-libs/auth/session.js
  var currentSession = null;
  var refreshTimer = null;
  var ownerRefreshInFlight = null;
  var _appOriginLoginInFlight = null;
  var focusRefreshInFlight = null;
  var loginInFlight = null;
  function persistSession(session) {
    save("session", {
      owner: session.owner,
      gaii: session.gaii,
      ghii: session.ghii,
      jwt: session.jwt,
      publicKey: session.publicKey,
      roles: session.roles,
      displayName: session.displayName || "",
      federated: session.federated || false,
      homeNode: session.homeNode || "",
      homeUrl: session.homeUrl || "",
      // H-2 app-origin grant session metadata (drives the consent gear on the login pill).
      _appOrigin: session._appOrigin || false,
      _app: session._app || null,
      _own: session._own || false
    });
  }
  async function restoreSessionFromCookie() {
    try {
      const data = await api("/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "X-AIMEAT-Refresh": "1" }
      });
      const token = data && data.data && data.data.token;
      if (!token) return null;
      const payload = parseJwt(token) || {};
      const ownerName = payload.owner || payload.sub;
      if (!ownerName) return null;
      const session = createSession({
        owner: ownerName,
        ghii: String(ownerName).indexOf("@") >= 0 ? ownerName : ownerName + "@" + NODE_ID,
        gaii: null,
        jwt: token,
        roles: payload.roles || [],
        displayName: ""
      });
      persistSession(session);
      currentSession = session;
      scheduleAutoRefresh(session);
      emit("login", session, { restored: true });
      return session;
    } catch (e) {
      if (!(e && /** @type {any} */
      e.code)) console.warn("[aimeat-auth] Restoring the session from the cookie failed:", e && /** @type {Error} */
      e.message);
      return null;
    }
  }
  function _buildAppSession(accessToken, appId, own, displayName, restored) {
    var payload = parseJwt(accessToken) || {};
    var ownerName = payload.owner || payload.sub;
    if (!ownerName) return null;
    var session = createSession({
      owner: ownerName,
      ghii: String(ownerName).indexOf("@") >= 0 ? ownerName : ownerName + "@" + NODE_ID,
      gaii: null,
      jwt: accessToken,
      roles: payload.roles || [],
      displayName: displayName || ""
    });
    session._appOrigin = true;
    session._app = appId || null;
    session._own = !!own;
    clearConsentAsk();
    persistSession(session);
    currentSession = session;
    scheduleAutoRefresh(session);
    emit("login", session, { restored: !!restored });
    return session;
  }
  function restoreSessionFromAppOrigin(interactive, prompt) {
    if (currentSession) return Promise.resolve(currentSession);
    if (_appOriginLoginInFlight) return _appOriginLoginInFlight;
    _appOriginLoginInFlight = (async function() {
      var r = await silentAppToken();
      var grant = r && r.ok && r.access_token ? r : null;
      var appId = r && r.app || null;
      var own = !!(r && r.own);
      if (!grant && r && r.error === "invalid_scope") {
        reportUngrantableScopes(r);
        return null;
      }
      if (!grant) noteConsentAsk(r);
      if (!grant && interactive && r && r.app && (r.error === "consent_required" || r.error === "login_required")) {
        appId = r.app;
        grant = await requestConsentPopup(r.app, r.scope, false, prompt);
        own = !!(grant && grant.own);
        if (grant && grant.app) appId = grant.app;
      }
      if (!grant || !grant.access_token) return null;
      return _buildAppSession(grant.access_token, appId, own, grant.display_name, !interactive);
    })();
    _appOriginLoginInFlight.finally(function() {
      _appOriginLoginInFlight = null;
    });
    return _appOriginLoginInFlight;
  }
  function scheduleAutoRefresh(session, soonMs) {
    if (refreshTimer) clearTimeout(refreshTimer);
    if (!session?.jwt) return;
    const payload = parseJwt(session.jwt);
    if (!payload || !payload.exp) return;
    const msUntilExpiry = payload.exp * 1e3 - Date.now();
    const refreshIn = soonMs || Math.max(msUntilExpiry - 5 * 60 * 1e3, 1e4);
    refreshTimer = setTimeout(async () => {
      try {
        await session.refresh();
        emit("refreshed", session);
        scheduleAutoRefresh(session);
      } catch (e) {
        console.warn("[aimeat-auth] Auto-refresh failed:", e.message);
        if (!sessionRefused(e) && !isExpired(session.jwt)) {
          scheduleAutoRefresh(session, RENEW_RETRY_MS);
          return;
        }
        emit("expired", { reason: "refresh_failed", error: e.message });
      }
    }, refreshIn);
  }
  function createSession(data) {
    const jwtPayload = data.jwt ? parseJwt(data.jwt) : null;
    let ownerVal = data.owner;
    if (ownerVal != null && typeof ownerVal !== "string") {
      ownerVal = typeof ownerVal === "object" && typeof ownerVal.name === "string" ? ownerVal.name : String(ownerVal);
    }
    let ghiiVal = data.ghii;
    if (ghiiVal != null && typeof ghiiVal !== "string") {
      ghiiVal = typeof ghiiVal === "object" && typeof ghiiVal.ghii === "string" ? ghiiVal.ghii : String(ghiiVal);
    }
    const session = (
      /** @type {Record<string, any>} */
      {
        ghii: ghiiVal || null,
        owner: ownerVal,
        gaii: data.gaii || null,
        identity: data.gaii || ghiiVal || null,
        jwt: data.jwt,
        roles: jwtPayload?.roles || data.roles || [],
        displayName: data.displayName || "",
        // SECURITY: Private keys are non-extractable CryptoKeys in IndexedDB, NOT here. _cryptoKey = in-memory ref only.
        _cryptoKey: data._cryptoKey || null,
        publicKey: data.publicKey,
        nodeUrl: NODE_URL,
        federated: data.federated || false,
        homeNode: data.homeNode || "",
        homeUrl: data.homeUrl || "",
        // Authenticated fetch wrapper — returns the parsed envelope for every answer, ok or not, without
        // throwing, so a caller can branch on res.ok / res.error.code itself. A caller MUST branch: an
        // envelope with ok:false is a refused call (401, 403, 429, 5xx), never an empty result, and a read
        // that was refused is never the basis of a write (AIMEAT.data.get() resolves null only for
        // NOT_FOUND and throws for the rest). An answer that is not JSON rejects from resp.json().
        async fetch(path, opts = {}) {
          if (isExpired(session.jwt)) {
            await session.refresh();
          }
          const url = NODE_URL + path;
          const headers = sessionHeaders(opts.headers, session.jwt, opts.body);
          const resp = await fetch(url, { ...opts, headers });
          if (resp.status === 403 && session._appOrigin && !session._scopeHealTried) {
            var missing2 = appScopeDrift(session);
            if (missing2.length) {
              session._scopeHealTried = true;
              var t = await silentAppToken();
              if (t && t.ok && t.access_token && !appScopeDrift({ _appOrigin: true, jwt: t.access_token })) {
                session.jwt = t.access_token;
                persistSession(session);
                scheduleAutoRefresh(session);
                var retryHeaders = new Headers(headers);
                retryHeaders.set("Authorization", "Bearer " + session.jwt);
                var retry = await fetch(url, { ...opts, headers: retryHeaders });
                return retry.json();
              }
              emit("scopes-stale", { app: session._app || null, missing: missing2 });
            }
          }
          return resp.json();
        },
        // Notify the signed-in owner (header bell + browser push if subscribed).
        async notify(title, opts = {}) {
          return session.fetch("/v1/notifications", {
            method: "POST",
            body: JSON.stringify({ title, body: opts.body, link: opts.link, type: opts.type })
          });
        },
        // Get a fresh access token. Owner sessions use the httpOnly refresh cookie; agent sessions
        // re-sign with their IndexedDB key. Concurrent owner refreshes share one in-flight request.
        async refresh() {
          if (session._appOrigin) {
            var t = await silentAppToken();
            if (!t || !t.access_token) throw new Error("App session expired — the owner is not logged in on the node.");
            session.jwt = t.access_token;
            session.roles = (parseJwt(session.jwt) || {}).roles || session.roles || [];
            var nameChanged = typeof t.display_name === "string" && t.display_name && t.display_name !== session.displayName;
            if (nameChanged) session.displayName = t.display_name;
            persistSession(session);
            scheduleAutoRefresh(session);
            if (nameChanged) emit("session-updated", session);
            return session;
          }
          if (session.federated) {
            throw new Error("Federated session expired. Please log in again.");
          }
          if (session.gaii) {
            const key = session._cryptoKey || await loadKey("agent_key");
            if (!key) throw new Error("Cannot refresh — no signing key found in IndexedDB");
            const timestamp = (/* @__PURE__ */ new Date()).toISOString();
            const signature = await sign(key, session.gaii + timestamp);
            const d2 = await api("/v1/auth/token", {
              method: "POST",
              body: JSON.stringify({ gaii: session.gaii, timestamp, signature })
            });
            session.jwt = d2.data.token;
            session.roles = (parseJwt(session.jwt) || {}).roles || session.roles || [];
            persistSession(session);
            scheduleAutoRefresh(session);
            return session;
          }
          if (ownerRefreshInFlight) return ownerRefreshInFlight;
          ownerRefreshInFlight = (async () => {
            const resp = await fetch(NODE_URL + "/v1/auth/refresh", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json", "X-AIMEAT-Refresh": "1" }
            });
            let data2 = null;
            let unreadable = null;
            try {
              data2 = await resp.json();
            } catch (e) {
              unreadable = e;
            }
            if (!resp.ok || !data2 || data2.ok === false) throw refreshFailure(resp, data2, unreadable);
            session.jwt = data2.data.token;
            session.roles = (parseJwt(session.jwt) || {}).roles || session.roles || [];
            var freshClaims = parseJwt(session.jwt) || {};
            if (freshClaims.owner && freshClaims.owner !== session.owner) {
              session.owner = freshClaims.owner;
              if (freshClaims.node) session.ghii = freshClaims.owner + "@" + freshClaims.node;
              session.identity = session.gaii || session.ghii || null;
            }
            if (typeof data2.data.display_name === "string") session.displayName = data2.data.display_name;
            persistSession(session);
            scheduleAutoRefresh(session);
            return session;
          })();
          try {
            return await ownerRefreshInFlight;
          } finally {
            ownerRefreshInFlight = null;
          }
        },
        // Check if session is valid
        get valid() {
          return session.jwt && !isExpired(session.jwt);
        }
      }
    );
    return session;
  }
  function refreshOnFocus() {
    const session = currentSession;
    if (!session || !session.jwt || session.federated) return;
    const payload = parseJwt(session.jwt);
    if (!payload || !payload.exp) return;
    const msUntilExpiry = payload.exp * 1e3 - Date.now();
    if (msUntilExpiry > 5 * 60 * 1e3) return;
    if (focusRefreshInFlight) return;
    const wasExpired = msUntilExpiry <= 0;
    focusRefreshInFlight = session.refresh().then(() => {
      emit("refreshed", session);
    }).catch((e) => {
      console.warn("[aimeat-auth] Focus refresh failed:", e.message);
      if (wasExpired) emit("expired", { reason: "refresh_failed", error: e.message });
    }).finally(() => {
      focusRefreshInFlight = null;
    });
  }
  async function sessionFromLogin(data) {
    const d = data.data;
    let ownerCryptoKey = null;
    if (d.owner_private_key) {
      ownerCryptoKey = await importEd25519Key(d.owner_private_key);
      await storeKey("owner_key", ownerCryptoKey);
    }
    const session = createSession({
      ghii: d.ghii.ghii,
      owner: d.owner.name,
      gaii: null,
      jwt: d.token,
      _cryptoKey: ownerCryptoKey,
      publicKey: d.owner_public_key || "",
      displayName: d.ghii.display_name || "",
      federated: d.federated || false,
      homeNode: d.home_node || "",
      homeUrl: d.home_url || ""
    });
    if (d.key_credentials) session._keyCredentials = d.key_credentials;
    persistSession(session);
    currentSession = session;
    scheduleAutoRefresh(session);
    emit("login", session, { restored: false });
    return session;
  }
  async function restoreStoredSession(username) {
    const stored = load("session");
    if (!stored) return hasSessionHint() ? await restoreSessionFromCookie() : null;
    if (username && stored.owner !== username) return null;
    await migrateKeysToIndexedDB();
    if (stored.gaii) {
      stored.gaii = null;
    }
    const cryptoKey = stored.gaii ? await loadKey("agent_key") : await loadKey("owner_key");
    const session = createSession({ ...stored, _cryptoKey: cryptoKey });
    const isOwnerLocal = !session.federated && !session.gaii;
    if (isOwnerLocal || isExpired(session.jwt)) {
      try {
        await session.refresh();
      } catch (e) {
        const msg = e && /** @type {Error} */
        e.message;
        if (!sessionRefused(e)) {
          console.warn("[aimeat-auth] The session could not be renewed; it is kept:", msg);
          if (isExpired(session.jwt)) return null;
          currentSession = session;
          scheduleAutoRefresh(session, RENEW_RETRY_MS);
          emit("login", session, { restored: true });
          return session;
        }
        remove("session");
        emit("expired", { reason: "refresh_failed", error: msg });
        return null;
      }
    }
    currentSession = session;
    scheduleAutoRefresh(session);
    emit("login", session, { restored: true });
    return session;
  }
  function userGestureActive() {
    const ua = typeof navigator !== "undefined" ? (
      /** @type {any} */
      navigator.userActivation
    ) : null;
    return !!(ua && ua.isActive);
  }
  var loginGestureWarned = false;
  function warnLoginInGesture() {
    if (loginGestureWarned) return;
    loginGestureWarned = true;
    console.warn("[aimeat-auth] AIMEAT.auth.login() was called from a click and found no session to restore, so nothing opened. login() only restores a session; call AIMEAT.auth.signIn() from your Sign In button to sign the person in.");
  }
  var auth = {
    nodeUrl: NODE_URL,
    nodeId: NODE_ID,
    /**
     * Register a new human identity (GHII) and get an authenticated session.
     *
     * The account signs in with a password, always: the session comes from POST /v1/ghii/login and
     * renews with the httpOnly refresh cookie. A call without `opts.password` used to sign in with the
     * account key (POST /v1/auth/token), which node 4.0.0 removes (OWNER_KEY_LOGIN_REMOVED_IN). Such a
     * call now gets a strong random password, made here and sent only to this node; the returned
     * session carries it once as `generatedPassword` (never stored), so the caller can show it to the
     * person, who needs it to sign in again on another device or after the session ends.
     * @param {string} username
     * @param {string} displayName
     * @param {{ password?: string, bio?: string, avatar?: string, locale?: string }} [opts]
     * @returns {Promise<object>} Session object with .fetch(), .refresh(), .jwt, .ghii (and
     *   .generatedPassword when the caller gave no password)
     */
    async register(username, displayName, opts = {}) {
      const generated = opts.password ? "" : generatedPassword();
      const password = opts.password || generated;
      await api("/v1/ghii", {
        method: "POST",
        credentials: "include",
        body: JSON.stringify({
          username,
          display_name: displayName,
          bio: opts.bio,
          avatar: opts.avatar,
          locale: opts.locale,
          password
        })
      });
      const session = await this.loginWithPassword(username, password);
      if (generated) session.generatedPassword = generated;
      return session;
    },
    /**
     * Login with stored credentials (auto-refreshes JWT if expired).
     * @returns {Promise<object|null>} Session or null if no stored credentials
     */
    async login(username) {
      const inGesture = userGestureActive();
      const s = await auth._restore(username);
      if (!s && inGesture) warnLoginInGesture();
      return s;
    },
    /**
     * login()'s restore, never a popup or a dialog. Internal: call login().
     * @param {string} [username]
     * @returns {Promise<any>}
     */
    async _restore(username) {
      if (isAppOrigin()) return await restoreSessionFromAppOrigin(false);
      if (username) return restoreStoredSession(username);
      if (!loginInFlight) {
        loginInFlight = (async () => {
          try {
            return await restoreStoredSession();
          } finally {
            loginInFlight = null;
          }
        })();
      }
      return loginInFlight;
    },
    pendingConsent,
    // what an updated app asks the person to allow, or null (consent-ask.js)
    /**
     * Sign in, interactively. Call it from a click handler: on an app origin it may open the consent
     * popup, and a browser opens a popup only inside a user gesture.
     *
     * On an app origin this is the silent bridge with the visible consent step allowed; anywhere else
     * it opens the sign-in modal, with `opts` passed to it ({ tab: 'register', onLogin, i18n }).
     * Resolves to the session, or null when nobody signed in: the popup was closed or blocked, the
     * modal was dismissed, or the app asks for a scope this node cannot grant. An existing session is
     * returned as it is, and reports nothing.
     *
     * `opts.onLogin(session)` and `opts.onSession(session, { restored })` are called once, in both
     * cases, for the session this call produced (on-login.js). onLogin was the modal's to call until
     * 2026-09-13, so on an app origin nobody called it.
     *
     * Added 2026-09-13. Before it the login pill's own button was the only interactive sign-in, and
     * apps reached it by clicking `#login button`, which is the theme control that renders first.
     * @param {object & { onLogin?: Function, register?: boolean, tab?: string }} [opts]
     * @returns {Promise<object|null>}
     */
    signIn(opts) {
      var o = opts || {};
      if (currentSession) return Promise.resolve(currentSession);
      var stop = onLoginWhileOpen({ onLogin: o.onLogin, onSession: o.onSession });
      if (isAppOrigin()) {
        return restoreSessionFromAppOrigin(true, o.register || o.tab === "register" ? "create" : "").finally(stop);
      }
      return new Promise(function(resolve) {
        showLoginModal(o, function() {
        }, function() {
          stop();
          resolve(currentSession);
        });
      });
    },
    /**
     * Login with username + password (works from any device).
     *
     * An account with two-step sign-in refuses the first call with code TOTP_REQUIRED; call again with
     * the second factor. The password travels a second time on purpose: the server holds no partial
     * login state between the two calls, so there is nothing a stolen intermediate token could carry.
     *
     * @param {string} username
     * @param {string} password
     * @param {{ totpCode?: string, backupCode?: string }} [secondFactor] The code from the
     *   authenticator app, or one unused backup code. Pass one, not both.
     * @returns {Promise<object>} Session object
     */
    async loginWithPassword(username, password, secondFactor) {
      const body = { username, password };
      if (secondFactor && secondFactor.totpCode) body.totp_code = secondFactor.totpCode;
      else if (secondFactor && secondFactor.backupCode) body.backup_code = secondFactor.backupCode;
      const data = await api("/v1/ghii/login", {
        method: "POST",
        credentials: "include",
        body: JSON.stringify(body)
      });
      return sessionFromLogin(data);
    },
    /**
     * Sign in with a passkey. `username` is optional and leaving it out is the better path: the
     * ceremony is discoverable, the device offers whatever it holds for this domain, and its answer
     * names the account. Ends in the same session the password path builds, because the server ends
     * in the same response.
     *
     * Throws with code PASSKEY_CANCELLED when the person closed the prompt, which a caller should
     * treat as "they changed their mind" rather than as a failure to show in red.
     */
    async signInWithPasskey(username) {
      const data = await passkeySignIn(username);
      return sessionFromLogin(data);
    },
    /** The answer of POST /v1/ghii/login/two-step/finish is a sign-in answer: the session it carries. */
    adoptLoginAnswer(data) {
      return sessionFromLogin(data);
    },
    /** Does this browser have WebAuthn? A caller shows the passkey button only when it does. */
    passkeySupported,
    /** Add THIS device to the signed-in account. Returns the stored passkey as the node describes it. */
    async addPasskey(label) {
      if (!currentSession?.jwt) throw new Error("Sign in first");
      const data = await passkeyAdd(currentSession.jwt, label);
      return data.data.passkey;
    },
    /**
     * The signed-in person's session, or null when nobody is signed in: the object onSession receives.
     * @returns {import('./on-login.js').AuthSession|null}
     */
    getSession() {
      return currentSession;
    },
    /**
     * Who to open an offline copy for: { owner, ghii, displayName, at } when this page load restored no
     * session because the node gave no answer and somebody signed in on this browser before; null while
     * a session is live and whenever the node was reached. It names a person and authorises nothing.
     * The 'offline' event carries the same value when it is found (last-identity.js).
     */
    offlineIdentity() {
      return currentSession ? null : offlineIdentity();
    },
    /**
     * Patch mutable, non-secret session metadata in place (e.g. displayName after a profile edit),
     * persist it, and notify the login pill so it re-renders live — no page reload.
     */
    updateSessionMeta(patch) {
      if (!currentSession || !patch) return;
      Object.assign(currentSession, patch);
      persistSession(currentSession);
      emit("session-updated", currentSession);
    },
    /**
     * Logout — clear stored credentials from localStorage and IndexedDB.
     * ORDER MATTERS: local state is dropped and 'logout' emitted SYNCHRONOUSLY, before the revoke.
     * "Logged out" must not depend on a network round-trip — with the revoke awaited first, every
     * subscriber reading getSession() meanwhile still saw the old session, which is how the header
     * kept the bell and "Me" next to a "Sign In" button (2026-08-07). Revoke + apex logout are
     * best-effort cleanup that runs after the UI already shows the truth.
     */
    async logout() {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
        refreshTimer = null;
      }
      ownerRefreshInFlight = null;
      const jwt = currentSession?.jwt;
      const onAppOrigin = isAppOrigin();
      currentSession = null;
      remove("session");
      remove("owner_key");
      forgetLastIdentity();
      emit("logout");
      await deleteKey("agent_key");
      await deleteKey("owner_key");
      try {
        await fetch(NODE_URL + "/v1/auth/revoke", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json", ...jwt ? { "Authorization": "Bearer " + jwt } : {} }
        });
      } catch (e) {
        console.warn("[aimeat-auth] Sign-out could not reach the node; the server session may still be open:", e && /** @type {Error} */
        e.message);
      }
      if (onAppOrigin) {
        try {
          await apexLogout();
        } catch (e) {
          console.warn("[aimeat-auth] Sign-out on the node address failed:", e && /** @type {Error} */
          e.message);
        }
      }
    },
    /**
     * Re-open the consent screen for the current app (H-2 in-app grant management).
     */
    async manageGrant() {
      const s = currentSession || load("session");
      if (!s || !s._app) return null;
      const res = await requestConsentPopup(s._app, appDeclaredScopes(), true);
      if (res && res.revoked) {
        await auth.logout();
        return { revoked: true };
      }
      if (res && res.access_token) return _buildAppSession(res.access_token, res.app || s._app, res.own != null ? !!res.own : s._own, void 0, false);
      return null;
    },
    /** True inside a published app that is kept apart from the node: on its own origin, or in the node's isolated frame. */
    isAppOrigin() {
      return isAppOrigin();
    },
    /** Open the sign-in modal (password + Google if configured). If a session arrives while it is open,
     *  `opts.onLogin(session)` and `opts.onSession(session, { restored })` are called once (on-login.js).
     *  `opts.redirect` is where an emailed sign-in link returns the person; this page when absent. */
    showLoginModal(opts) {
      var o = opts || {};
      showLoginModal(o, function() {
      }, onLoginWhileOpen({ onLogin: o.onLogin, onSession: o.onSession }));
    },
    /** Check if there are stored credentials */
    get hasSession() {
      return !!load("session");
    },
    /** Get stored GHII without authenticating */
    get storedGhii() {
      const s = load("session");
      return s?.ghii || null;
    },
    /** Register an event listener. A 'login' listener gets (session, { restored }). */
    on(event, fn) {
      on(event, fn);
    },
    /** Remove an event listener */
    off(event, fn) {
      off(event, fn);
    },
    /** Check if running inside a sandboxed iframe (no localStorage access) */
    get inSandbox() {
      try {
        localStorage.getItem("_test");
        return false;
      } catch {
        return true;
      }
    },
    /**
     * Request auth credentials from the parent window via postMessage (sandboxed-iframe fallback).
     * @returns {Promise<object|null>} Session-like object with .jwt and .fetch(), or null
     */
    requestParentAuth(timeout = 3e3) {
      if (window === window.parent) return Promise.resolve(null);
      return parentAuth(timeout).then((answer) => {
        if (!answer) return null;
        const jwt = answer.jwt;
        const effectiveNodeUrl = answer.nodeUrl || NODE_URL;
        const session = (
          /** @type {Record<string, any>} */
          {
            jwt,
            nodeUrl: effectiveNodeUrl,
            owner: null,
            gaii: null,
            ghii: null,
            identity: null,
            get valid() {
              return jwt && !isExpired(jwt);
            },
            async fetch(path, opts = {}) {
              const url = effectiveNodeUrl + path;
              const headers = sessionHeaders(opts.headers, jwt, opts.body);
              const resp = await fetch(url, { ...opts, headers });
              return resp.json();
            },
            async notify(title, opts = {}) {
              return session.fetch("/v1/notifications", {
                method: "POST",
                body: JSON.stringify({ title, body: opts.body, link: opts.link, type: opts.type })
              });
            }
          }
        );
        const payload = parseJwt(jwt);
        if (payload) {
          session.gaii = payload.sub || null;
          session.owner = payload.owner || null;
          session.identity = session.gaii || session.ghii || null;
        }
        currentSession = session;
        emit("login", session, { restored: true });
        return session;
      });
    },
    // Capability flag so an embedding app can feature-detect the compact login pill.
    compactPill: true,
    /**
     * Mount the login button, which handles the whole sign-in and shows the signed-in person's name,
     * the language switch, the theme switch and sign-out. Delegates the render to pill.js.
     * SHOW THE APP FROM onSession: it runs once for every session that becomes available, the
     * restore on page load (`restored: true`) and a sign-in (`restored: false`), so it is the one
     * handler a page needs. onLogin runs after a sign-in or a registration only, never for a restored
     * session (on-login.js). Never reload the page from either.
     * @param {string|Element|object} selector - CSS selector, DOM element, OR (options-first) the opts.
     * @param {import('./on-login.js').MountLoginOptions} [opts]
     */
    mountLoginButton(selector, opts = {}) {
      return mountPill(auth, selector, opts);
    }
  };

  // src/static/sdk-libs/auth/ink.js
  var LIGHT = "--aimeat-ink:var(--aimeat-pill-fg,var(--text,#1A1A2E));--aimeat-paper:var(--aimeat-pill-bg,var(--bg,#FAFAF8))";
  var DARK = "--aimeat-ink:var(--aimeat-pill-fg,var(--text,#EDEEF2));--aimeat-paper:var(--aimeat-pill-bg,var(--bg,#14151A))";
  function inkVarsCss(roots) {
    var light = roots.join(",");
    var dark = roots.map(function(r) {
      return 'html[data-theme="dark"] ' + r;
    }).join(",");
    var system = roots.map(function(r) {
      return 'html:not([data-theme="light"]) ' + r;
    }).join(",");
    return light + "{" + LIGHT + "}" + dark + "{" + DARK + "}@media (prefers-color-scheme:dark){" + system + "{" + DARK + "}}";
  }
  var INKS = [
    { draw: "var(--aimeat-ink)", set: "--aimeat-pill-fg", onLight: "#1A1A2E", onDark: "#EDEEF2" },
    { draw: "var(--aimeat-pill-ok,var(--success-fg,#047857))", set: "--aimeat-pill-ok", onLight: "#047857", onDark: "#34D399" },
    { draw: "var(--aimeat-pill-bad,var(--danger-fg,#C8322A))", set: "--aimeat-pill-bad", onLight: "#B42318", onDark: "#F87171" }
  ];
  var MIN_CONTRAST = 4.5;
  var MARK = "data-aimeat-ink-guard";
  var pen;
  function rgbaOf(css) {
    if (!css) return null;
    if (pen === void 0) {
      try {
        var c = document.createElement("canvas");
        c.width = 1;
        c.height = 1;
        pen = c.getContext("2d", { willReadFrequently: true });
      } catch (err) {
        console.debug("aimeat-auth: no canvas, the pill keeps the page colours", err);
        pen = null;
      }
    }
    if (!pen) return null;
    try {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = "#000";
      pen.fillStyle = css;
      pen.fillRect(0, 0, 1, 1);
      var d = pen.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch (err) {
      console.debug("aimeat-auth: a colour could not be read, the pill keeps it", css, err);
      return null;
    }
  }
  function luminance(c) {
    var ch = c.slice(0, 3).map(function(v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) {
    var la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }
  function guardInk(at, host) {
    var h = (
      /** @type {HTMLElement|null} */
      host || at
    );
    if (!at || !h || !at.isConnected || typeof getComputedStyle !== "function") return;
    if (h.hasAttribute(MARK)) {
      INKS.forEach(function(k) {
        h.style.removeProperty(k.set);
      });
      h.removeAttribute(MARK);
    }
    var probes = INKS.map(function(k) {
      var s = document.createElement("span");
      s.setAttribute("aria-hidden", "true");
      s.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;color:" + k.draw + ";background-color:var(--aimeat-paper)";
      at.appendChild(s);
      return s;
    });
    var paper2 = rgbaOf(getComputedStyle(probes[0]).backgroundColor);
    var drawn = probes.map(function(s) {
      return rgbaOf(getComputedStyle(s).color);
    });
    probes.forEach(function(s) {
      at.removeChild(s);
    });
    if (!paper2 || paper2[3] < 0.6) return;
    var dark = rgbaOf(INKS[0].onLight), light = rgbaOf(INKS[0].onDark);
    if (!dark || !light) return;
    var paperIsLight = contrast(dark, paper2) >= contrast(light, paper2);
    var fixed = false;
    INKS.forEach(function(k, n) {
      var c = drawn[n];
      if (!c || contrast(c, paper2) >= MIN_CONTRAST) return;
      h.style.setProperty(k.set, paperIsLight ? k.onLight : k.onDark);
      fixed = true;
    });
    if (fixed) h.setAttribute(MARK, "1");
  }
  function watchInk(at, host) {
    var queued = 0;
    var again = function() {
      if (queued) return;
      queued = requestAnimationFrame(function() {
        queued = 0;
        guardInk(at(), host);
      });
    };
    var obs = typeof MutationObserver === "function" ? new MutationObserver(again) : null;
    if (obs) obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-aimeat-theme", "style", "class"] });
    var mq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    if (mq && mq.addEventListener) mq.addEventListener("change", again);
    var onLoad = function(e) {
      var t = (
        /** @type {any} */
        e.target
      );
      if (t && t.tagName === "LINK") again();
    };
    document.addEventListener("load", onLoad, true);
    return function() {
      if (obs) obs.disconnect();
      if (mq && mq.removeEventListener) mq.removeEventListener("change", again);
      document.removeEventListener("load", onLoad, true);
      if (queued) cancelAnimationFrame(queued);
    };
  }

  // src/static/sdk-libs/_core/escape.js
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // src/static/sdk-libs/auth/theme.js
  function escHtml(s) {
    return escapeHtml(s);
  }
  var AIMEAT_THEME_KEY = "aimeat-theme";
  function aimeatReadTheme() {
    try {
      var u = new URLSearchParams(location.search).get("mode");
      if (u === "light" || u === "dark") return u;
    } catch {
    }
    var s = aimeatThemeChoice();
    if (s === "light" || s === "dark") return s;
    var attr = document.documentElement.dataset.theme;
    if (attr === "light" || attr === "dark") return attr;
    return s === "auto" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function osMode() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function aimeatThemeChoice() {
    var s = null;
    try {
      s = localStorage.getItem(AIMEAT_THEME_KEY);
    } catch {
    }
    return s === "light" || s === "dark" || s === "auto" ? s : "";
  }
  function aimeatApplyTheme(t) {
    var shown = t === "auto" ? osMode() : t === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = shown;
    try {
      localStorage.setItem(AIMEAT_THEME_KEY, t === "auto" ? "auto" : shown);
    } catch {
    }
    try {
      window.dispatchEvent(new CustomEvent("aimeat-theme-change", { detail: { theme: shown, choice: t === "auto" ? "auto" : shown } }));
    } catch {
    }
  }
  function aimeatRestoreMode() {
    try {
      var u = new URLSearchParams(location.search).get("mode");
      if (u === "light" || u === "dark") document.documentElement.dataset.theme = u;
    } catch {
    }
  }
  var FIXED_LIGHT = "fixed";
  function styleOnlyMode() {
    try {
      var m = document.querySelector('meta[name="aimeat-light"][data-look]');
      var v = m && m.getAttribute("data-look");
      return v === "light" || v === "dark" ? v : null;
    } catch {
      return null;
    }
  }
  function aimeatFixedLight() {
    try {
      var m = document.querySelector('meta[name="aimeat-light"]');
      var v = m && m.getAttribute("content");
      return !!v && v.trim().toLowerCase() === FIXED_LIGHT;
    } catch {
      return false;
    }
  }
  var SUN_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  function modeButtonParts(i) {
    var shown = aimeatReadTheme();
    var target = shown === "dark" ? "light" : "dark";
    var label = target === "dark" ? i.toDark || "Switch to dark" : i.toLight || "Switch to light";
    return { shown, target, label, icon: shown === "dark" ? MOON_SVG : SUN_SVG };
  }
  function modeSwitchHtml(i) {
    var p = modeButtonParts(i);
    var fixed = aimeatFixedLight();
    var why = i.fixedRegister || "This register keeps its own light";
    var only = styleOnlyMode();
    if (only) {
      why = only === "light" ? i.styleLightOnly || "This style has a light mode only" : i.styleDarkOnly || "This style has a dark mode only";
      p.icon = only === "dark" ? MOON_SVG : SUN_SVG;
    }
    var stood = fixed || !!only;
    return '<span id="aimeat-mode-switch" class="aimeat-mode-one' + (stood ? " aimeat-seg--fixed" : "") + '"' + (stood ? ' title="' + escHtml(why) + '"' : "") + '><button type="button" class="aimeat-icon-btn" data-mode="' + p.target + '"' + (stood ? ' disabled aria-disabled="true" aria-label="' + escHtml(why) + '"' : ' title="' + escHtml(p.label) + '" aria-label="' + escHtml(p.label) + '"') + ">" + p.icon + "</button></span>";
  }
  function wireModeSwitch(container, i) {
    var root = container.querySelector("#aimeat-mode-switch");
    if (!root) return;
    if (aimeatFixedLight() || styleOnlyMode()) return;
    var btn = (
      /** @type {HTMLElement|null} */
      root.querySelector("button[data-mode]")
    );
    if (!btn) return;
    var words2 = i || {};
    function sync() {
      var p = modeButtonParts(words2);
      btn.setAttribute("data-mode", p.target);
      btn.setAttribute("title", p.label);
      btn.setAttribute("aria-label", p.label);
      btn.innerHTML = p.icon;
    }
    btn.addEventListener("click", function() {
      aimeatApplyTheme(btn.getAttribute("data-mode"));
      sync();
    });
    window.addEventListener("aimeat-theme-change", sync);
    if (window.matchMedia) {
      var mq = window.matchMedia("(prefers-color-scheme: dark)");
      var onOs = function() {
        if (aimeatThemeChoice() === "auto") aimeatApplyTheme("auto");
      };
      if (mq.addEventListener) mq.addEventListener("change", onOs);
    }
  }
  function wireAutoMode(container) {
    var b = container.querySelector("button[data-mode-auto]");
    if (!b || aimeatFixedLight() || styleOnlyMode()) return;
    var sync = function() {
      b.setAttribute("aria-pressed", String(aimeatThemeChoice() === "auto"));
    };
    b.addEventListener("click", function() {
      aimeatApplyTheme(aimeatThemeChoice() === "auto" ? aimeatReadTheme() : "auto");
      sync();
    });
    window.addEventListener("aimeat-theme-change", sync);
  }
  function aimeatAutoChosen() {
    return aimeatThemeChoice() === "auto";
  }
  function ensureAuthPillStyles() {
    if (document.getElementById("aimeat-auth-pill-css")) return;
    var st = document.createElement("style");
    st.id = "aimeat-auth-pill-css";
    var ink3 = "var(--aimeat-ink)";
    var paper2 = "var(--aimeat-paper)";
    var font2 = "var(--aimeat-pill-font,var(--font-showroom-body,var(--font,system-ui,sans-serif)))";
    var frame = "var(--shape-frame,2px) solid ";
    var frameInk = "var(--shape-frame-colour," + ink3 + ")";
    var frameCur = "var(--shape-frame-colour,currentColor)";
    var hot = "var(--aimeat-pill-name,var(--accent,#E8564A))";
    var labelCase = "text-transform:var(--shape-case-label,uppercase);letter-spacing:calc(var(--shape-tracking-label,.1em) * .6)";
    var actionCase = "text-transform:var(--shape-case-action,uppercase);letter-spacing:var(--shape-tracking-action,.04em)";
    st.textContent = [
      inkVarsCss([".aimeat-auth-wrap", ".aimeat-auth-out", ".aimeat-auth-pill"]),
      ".aimeat-auth-pill{display:inline-flex;align-items:center;gap:10px;padding:4px 11px;",
      "border:" + frame + frameInk + ";background:" + paper2 + ";color:" + ink3 + ";",
      "border-radius:var(--aimeat-pill-radius,0);font-family:" + font2 + ";font-size:13px;line-height:1.4}",
      ".aimeat-auth-dot{display:inline-block;flex:0 0 auto;width:9px;height:9px;",
      "background:var(--aimeat-pill-live,var(--success,#10B981))}",
      ".aimeat-auth-label{display:inline-flex;align-items:center;font-size:11px;font-weight:800;" + labelCase + "}",
      ".aimeat-auth-ghii{font-weight:800;font-size:13px;color:var(--aimeat-pill-name,var(--accent,#E8564A))}",
      "a.aimeat-auth-ghii,a.aimeat-auth-ghii:visited{text-decoration:none;color:var(--aimeat-pill-name,var(--accent,#E8564A))}",
      "a.aimeat-auth-ghii:hover,a.aimeat-auth-ghii:focus-visible{text-decoration:underline;color:var(--aimeat-pill-name,var(--accent,#E8564A))}",
      ".aimeat-auth-fed{display:inline-flex;align-items:center;gap:3px;font-size:10px;font-weight:700;letter-spacing:.04em;",
      "padding:1px 6px;border:" + frame + frameCur + "}",
      ".aimeat-auth-gear{appearance:none;background:none;border:" + frame + frameCur + ";color:inherit;border-radius:0;",
      "padding:2px 7px;cursor:pointer;font-size:13px;line-height:1}",
      /* An icon button in the pill's row: the light/dark switch and sign-out, the size of the cluster's
         segments (cluster.js), framed like them. */
      ".aimeat-icon-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;",
      "width:26px;height:26px;padding:0;margin:0;background:transparent;color:inherit;cursor:pointer;",
      "border:" + frame + frameCur + ";border-radius:var(--aimeat-pill-radius,0);line-height:0}",
      ".aimeat-icon-btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}",
      ".aimeat-icon-btn[disabled]{cursor:default;opacity:.55}",
      ".aimeat-mode-one{display:inline-flex}",
      ".aimeat-icon-btn:hover:not([disabled]),.aimeat-auth-gear:hover{color:" + hot + ";border-color:" + hot + "}",
      /* Signed out: the cluster beside one quiet framed control, ink on the page in both modes. A filled
         slab here (a white block in dark mode) was louder than the page's own one loud action
         (usability review 2026-11-28). A page that sets --aimeat-pill-cta-bg still gets its fill. */
      ".aimeat-auth-out{display:inline-flex;align-items:center;gap:10px;color:" + ink3 + "}",
      ".aimeat-sign-btn{appearance:none;padding:6px 14px;background:var(--aimeat-pill-cta-bg,transparent);",
      "color:var(--aimeat-pill-cta-fg," + ink3 + ");border:" + frame + frameInk + ";border-radius:var(--aimeat-pill-radius,0);cursor:pointer;",
      "font-family:" + font2 + ";font-size:12px;font-weight:800;" + actionCase + ";line-height:1.4;",
      "transition:color .12s,border-color .12s}",
      ".aimeat-sign-btn:hover{color:" + hot + ";border-color:" + hot + "}",
      ".aimeat-sign-btn:focus-visible{outline:2px solid currentColor;outline-offset:2px}",
      /* Compact: the account button, and the pill as its popover. */
      ".aimeat-auth-wrap{position:relative;display:inline-flex;align-items:center}",
      ".aimeat-auth-compact{display:none;align-items:center;gap:7px;padding:5px 11px 5px 9px;cursor:pointer;",
      "background:" + paper2 + ";color:" + ink3 + ";border:" + frame + frameInk + ";border-radius:var(--aimeat-pill-radius,0);",
      "font-family:" + font2 + ";font-size:13px}",
      ".aimeat-auth-compact .cdot{width:8px;height:8px;flex:0 0 auto;background:var(--aimeat-pill-live,var(--success,#10B981))}",
      ".aimeat-auth-compact .cini{font-weight:800;letter-spacing:.3px;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
      ".aimeat-auth-compact .ccar{font-size:9px;opacity:.75;transition:transform .18s}",
      ".aimeat-auth-wrap.aimeat-open .aimeat-auth-compact .ccar{transform:rotate(180deg)}",
      ".aimeat-auth-compact .cico{display:block;flex:0 0 auto}",
      "@media (max-width:600px){",
      ".aimeat-auth-compact{display:inline-flex}",
      /* The panel is as wide as a phone allows, up to 360px: sized to its content it shrank to the
         compact button's width and broke every line of the AI detail in two (2026-11-30). */
      ".aimeat-auth-wrap>.aimeat-auth-pill{position:absolute;top:calc(100% + 8px);right:0;z-index:1000;",
      "display:none!important;flex-wrap:wrap!important;justify-content:flex-start;row-gap:9px;padding:10px 12px;box-sizing:border-box;",
      "width:min(360px,calc(100vw - 24px));box-shadow:6px 6px 0 var(--aimeat-pill-cta-shadow,var(--sun,#FFB52E))}",
      ".aimeat-auth-wrap.aimeat-open>.aimeat-auth-pill{display:flex!important}",
      /* Signed out: the controls fold behind the settings trigger and Sign In keeps its place. The
         popover hangs from the whole row's right edge (the wrap stands aside as a positioning box),
         because the trigger sits left of Sign In and a panel hung from it ran off the left edge. */
      ".aimeat-auth-out{position:relative}",
      ".aimeat-auth-out>.aimeat-auth-wrap{position:static}",
      ".aimeat-auth-wrap>.aimeat-ctl{position:absolute;top:calc(100% + 8px);right:0;z-index:1000;",
      "display:none!important;flex-wrap:wrap;gap:8px;padding:10px 12px;",
      "background:" + paper2 + ";color:" + ink3 + ";border:" + frame + frameInk + ";border-radius:var(--aimeat-pill-radius,0);",
      "max-width:calc(100vw - 24px);box-shadow:6px 6px 0 var(--aimeat-pill-cta-shadow,var(--sun,#FFB52E))}",
      ".aimeat-auth-wrap.aimeat-open>.aimeat-ctl{display:flex!important}",
      "}"
    ].join("");
    (document.head || document.documentElement).appendChild(st);
  }
  function pillInitials(s) {
    s = (s || "").trim();
    if (!s) return "•";
    s = s.split("@")[0].split("#")[0].trim();
    var parts = s.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    return s.slice(0, 2).toUpperCase();
  }

  // src/static/sdk-libs/auth/i18n.js
  var MODAL_LANGS = ["en", "fi", "es"];
  function currentModalLang() {
    return (
      /** @type {string} */
      readLang(MODAL_LANGS)
    );
  }
  function flattenModalI18n(obj, prefix, out) {
    out = out || {};
    prefix = prefix || "";
    for (var k in obj) {
      if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
      var key = prefix ? prefix + "." + k : k;
      var v = obj[k];
      if (v && typeof v === "object" && !Array.isArray(v)) flattenModalI18n(v, key, out);
      else out[key] = v;
    }
    return out;
  }
  async function loadModalI18n(lang) {
    var v = Date.now();
    var t = {};
    try {
      var enRes = await fetch(NODE_URL + "/locales/en.json?v=" + v);
      if (enRes.ok) t = flattenModalI18n(await enRes.json());
    } catch {
    }
    if (lang !== "en") {
      try {
        var locRes = await fetch(NODE_URL + "/locales/" + lang + ".json?v=" + v);
        if (locRes.ok) {
          var loc = flattenModalI18n(await locRes.json());
          for (var lk in loc) if (Object.prototype.hasOwnProperty.call(loc, lk)) t[lk] = loc[lk];
        }
      } catch {
      }
    }
    var out = {};
    for (var k in t) {
      if (Object.prototype.hasOwnProperty.call(t, k) && k.indexOf("modal.") === 0) out[k.slice(6)] = t[k];
    }
    return out;
  }

  // src/static/sdk-libs/auth/modal-styles.js
  var ink = "var(--aimeat-ink)";
  var paper = "var(--aimeat-paper)";
  var dim = "var(--text-dim,#6B7280)";
  var line = "var(--border,#E5E7EB)";
  var accent = "var(--accent,#E8564A)";
  var sun = "var(--sun,#FFB52E)";
  var onSun = "var(--on-sun,#1A1A2E)";
  var okc = "var(--success-fg,#047857)";
  var font = "var(--font-showroom-body,'Archivo','DM Sans',system-ui,sans-serif)";
  var poster = "var(--font-poster,'Archivo Black','Archivo',system-ui,sans-serif)";
  var wordmark = "var(--font-wordmark,'Archivo Black','Archivo',system-ui,sans-serif)";
  var section = "var(--font-poster-section,'Archivo','DM Sans',system-ui,sans-serif)";
  var mono = "var(--font-mono,'JetBrains Mono','SF Mono',monospace)";
  var HEART_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7.5-4.6-9.6-9.2C.8 8.2 3 4.5 6.7 4.5c2 0 3.6 1.1 4.5 2.6.9-1.5 2.5-2.6 4.5-2.6 3.7 0 5.9 3.7 4.3 7.3C19.5 16.4 12 21 12 21z"></path></svg>';
  var RULE_MARKS = '<svg class="r-ok" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M2 6.5 5 9.5 10 3"></path></svg><svg class="r-no" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="2" width="8" height="8"></rect></svg>';
  var MODAL_CSS = [
    inkVarsCss([".aimeat-scrim"]),
    ".aimeat-scrim{position:fixed;inset:0;background:rgba(26,26,46,.4);backdrop-filter:blur(8px);display:flex;",
    "align-items:flex-start;justify-content:center;overflow-y:auto;z-index:99999;padding:24px;font-family:" + font + "}",
    ".aimeat-dlg{background:" + paper + ";color:" + ink + ";border:3px solid " + ink + ";box-shadow:12px 12px 0 " + sun + ";",
    "max-width:420px;width:100%;margin:auto;box-sizing:border-box}",
    ".aimeat-dlg.aimeat-in{animation:aimeatModalIn .3s ease}",
    "@keyframes aimeatModalIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}",
    /* The head: the crumb, the masthead, the tabs. */
    ".aimeat-head{padding:22px 28px 0}",
    // The crumb wraps as a whole: on a phone the address goes under the wordmark, and the right-hand
    // controls under both when they do not fit beside them, so the address never stands one character
    // a line (usability review 2026-11-28, 360 px).
    ".aimeat-crumb{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px}",
    // The brand takes what the right-hand controls leave (flex-basis 0), so the X stays on the first
    // line and the address wraps inside the brand instead (360 px review, 2026-11-28).
    ".aimeat-brand{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 10px;min-width:min(100%,14ch);flex:1 1 0}",
    ".aimeat-mark{display:inline-flex;align-items:center;gap:1px;font-family:" + wordmark + ";font-weight:400;",
    "font-size:15px;letter-spacing:-.01em;line-height:1;color:" + ink + "}",
    ".aimeat-mark svg{width:13px;height:13px;fill:" + accent + "}",
    ".aimeat-mark b{font-weight:inherit;color:" + accent + "}",
    // The whole address, wrapped when it is long, never cut to "koeajo-uusi4172…" (review of v33, K24).
    ".aimeat-host{font:400 12px/1.3 " + mono + ";color:" + dim + ";overflow-wrap:anywhere;min-width:0}",
    ".aimeat-crumb-right{display:flex;align-items:center;gap:8px;flex:0 0 auto}",
    ".aimeat-close{appearance:none;width:26px;height:26px;padding:0;margin:0;display:inline-flex;align-items:center;justify-content:center;",
    "border:2px solid " + ink + ";background:transparent;color:" + ink + ";cursor:pointer;transition:color .12s,border-color .12s}",
    ".aimeat-close svg{width:12px;height:12px;stroke:currentColor;stroke-width:2.5;fill:none;stroke-linecap:square}",
    ".aimeat-close:hover{color:" + accent + ";border-color:" + accent + "}",
    ".aimeat-langsw{display:inline-flex;align-items:stretch;height:26px;flex:0 0 auto;border:2px solid " + ink + "}",
    ".aimeat-lang{appearance:none;border:0;background:transparent;color:" + ink + ";opacity:.6;font:700 11px/1 " + font + ";",
    "letter-spacing:.4px;padding:0 10px;margin:0;cursor:pointer;display:inline-flex;align-items:center;transition:opacity .12s}",
    ".aimeat-lang:hover{opacity:.9}",
    ".aimeat-lang.active{opacity:1;background:" + ink + ";color:" + paper + ";cursor:default}",
    ".aimeat-headline{margin:18px 0 0;font-family:" + poster + ";font-weight:var(--font-poster-weight,400);font-size:34px;",
    "line-height:var(--font-poster-leading,1);letter-spacing:var(--font-poster-tracking,.01em);color:" + ink + ";text-wrap:pretty}",
    ".aimeat-line{margin:10px 0 0;font-size:14px;line-height:1.5;font-weight:400;color:" + dim + "}",
    ".aimeat-tabs{display:flex;margin-top:18px;border-top:3px solid " + ink + "}",
    ".aimeat-tab{appearance:none;flex:1;background:none;border:0;border-bottom:2px solid transparent;border-radius:0;padding:10px 12px;",
    "cursor:pointer;font:600 13px/1.4 " + font + ";text-transform:uppercase;letter-spacing:.04em;color:" + dim + ";transition:color .15s}",
    ".aimeat-tab:hover{color:" + ink + "}",
    ".aimeat-tab.active{background:" + sun + ";color:" + onSun + ";border-bottom-color:" + ink + ";cursor:default}",
    /* The body and the sub-views share one padding; fields are underlines. */
    ".aimeat-body{padding:22px 28px 26px}",
    ".aimeat-field{margin-bottom:18px}",
    ".aimeat-label{display:flex;align-items:baseline;gap:8px;margin:0 0 2px;font:700 11.5px/1.4 " + font + ";",
    "letter-spacing:.1em;text-transform:uppercase;color:" + accent + "}",
    ".aimeat-opt{font:400 11px/1.4 " + mono + ";letter-spacing:0;text-transform:none;color:" + dim + "}",
    ".aimeat-inp{display:block;width:100%;box-sizing:border-box;background:transparent;border:0;border-bottom:3px solid " + ink + ";",
    "border-radius:0;padding:9px 0;font:400 16px/1.4 " + font + ";color:" + ink + ";outline:none;transition:border-color .15s}",
    ".aimeat-inp:focus{border-bottom-color:" + accent + "}",
    ".aimeat-inp::placeholder{color:" + dim + ";font-weight:600}",
    /* A field's hint is always shown. Shown only on focus, it folded away when the field lost focus,
       and the button under the form moved 25 to 43 px while it was being pressed, so the first press
       missed it (usability review, 2026-11-28). */
    ".aimeat-hint{margin:7px 0 0;font:400 12.5px/1.45 " + font + ";color:" + dim + "}",
    ".aimeat-hint a{color:" + ink + ";text-decoration:underline;overflow-wrap:anywhere}",
    ".aimeat-hint a:hover{color:" + accent + "}",
    /* The passkey's hint stands between its button and the first field: space under it. */
    ".aimeat-oauth-btn + .aimeat-hint{margin:0 0 22px}",
    /* The username rules: shown from the first typed character, each turning green as it is met, and
       kept while there is a value, so leaving the field moves nothing under it. */
    ".aimeat-rules{display:none;margin-top:8px;flex-direction:column;gap:3px}",
    ".aimeat-rules.on{display:flex}",
    ".aimeat-rule{display:flex;align-items:center;gap:7px;font:400 12.5px/1.45 " + font + ";color:" + dim + "}",
    ".aimeat-rule svg{width:12px;height:12px;flex:0 0 auto}",
    ".aimeat-rule .r-ok{display:none}",
    ".aimeat-rule.ok{color:" + okc + "}",
    ".aimeat-rule.ok .r-ok{display:block}",
    ".aimeat-rule.ok .r-no{display:none}",
    /* The loud action is an ink slab; the quiet ones are underlined words. */
    // The row wraps, and a long quiet action ("Takaisin kirjautumiseen") goes under the slab rather
    // than past the dialog's edge (360 px review, 2026-11-28).
    ".aimeat-actions{display:flex;flex-wrap:wrap;align-items:center;gap:14px 22px;margin-top:4px}",
    ".aimeat-go{appearance:none;background:" + ink + ";color:" + paper + ";border:0;border-radius:0;padding:13px 20px;cursor:pointer;",
    "font:600 13px/1.4 " + font + ";text-transform:uppercase;letter-spacing:.04em;box-shadow:4px 4px 0 " + sun + ";",
    "transition:transform .12s,box-shadow .12s}",
    ".aimeat-go:hover{transform:translate(2px,2px);box-shadow:2px 2px 0 " + sun + "}",
    ".aimeat-go:disabled{opacity:.45;transform:none;cursor:default}",
    ".aimeat-cancel{appearance:none;background:none;border:0;border-bottom:2px solid " + ink + ";border-radius:0;padding:0 0 1px;",
    "cursor:pointer;font:600 12.5px/1.5 " + font + ";text-transform:uppercase;letter-spacing:.04em;color:" + ink + ";",
    "max-width:100%;text-align:left}",
    ".aimeat-cancel:hover{color:" + accent + ";border-bottom-color:" + accent + "}",
    ".aimeat-links{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin-top:16px}",
    ".aimeat-link{font:600 11.5px/1.5 " + font + ";text-transform:uppercase;letter-spacing:.04em;color:" + dim + ";",
    "text-decoration:none;border-bottom:2px solid " + dim + ";padding-bottom:1px;cursor:pointer}",
    ".aimeat-link:hover{color:" + accent + ";border-bottom-color:" + accent + "}",
    ".aimeat-err{margin:10px 0 0;font:600 13px/1.45 " + font + ";color:" + accent + ";display:none}",
    ".aimeat-msg{margin:10px 0 0;font:600 13px/1.45 " + font + ";color:" + okc + ";display:none}",
    /* Social sign-in: a mono "or" between hairlines, then ink-framed boxes. */
    ".aimeat-or{display:flex;align-items:center;gap:12px;margin:22px 0 18px}",
    ".aimeat-or span{flex:1;height:1px;background:" + line + "}",
    ".aimeat-or b{flex:0 0 auto;font:500 11px/1 " + mono + ";letter-spacing:.1em;text-transform:uppercase;color:" + accent + "}",
    ".aimeat-oauth-btn{appearance:none;width:100%;box-sizing:border-box;min-height:44px;display:flex;align-items:center;justify-content:center;",
    "gap:10px;margin-bottom:8px;padding:8px 12px;background:transparent;border:2px solid " + ink + ";border-radius:0;color:" + ink + ";",
    "cursor:pointer;font:600 14px/1.2 " + font + ";transition:border-color .15s,color .15s}",
    ".aimeat-oauth-btn:hover{border-color:" + accent + ";color:" + accent + "}",
    /* The provider buttons open the body; the "or" line under them parts them from the form. */
    ".aimeat-providers .aimeat-or{margin:14px 0 18px}",
    /* The sub-views (reset, recover, email code) open with a section headline. */
    ".aimeat-sub-title{margin:0 0 8px;font-family:" + section + ";font-weight:var(--font-poster-section-weight,400);font-size:21px;",
    "line-height:.95;text-transform:uppercase;letter-spacing:-.02em;color:" + ink + "}",
    ".aimeat-sub-desc{margin:0 0 16px;font:400 13.5px/1.5 " + font + ";color:" + dim + "}",
    /* What you get: a numbered index under an ink rule, the last line in bold. */
    ".aimeat-why{padding:18px 28px 22px;border-top:3px solid " + ink + "}",
    ".aimeat-why-title{margin:0 0 6px;font-family:" + section + ";font-weight:var(--font-poster-section-weight,400);font-size:21px;",
    "line-height:.95;text-transform:uppercase;letter-spacing:-.02em;color:" + ink + "}",
    ".aimeat-why-row{display:grid;grid-template-columns:28px minmax(0,1fr);gap:0 8px;align-items:baseline;padding:9px 0;",
    "border-bottom:1px solid " + line + ";font:400 13.5px/1.45 " + font + ";color:" + ink + "}",
    ".aimeat-why-row:last-child{border-bottom:0}",
    ".aimeat-why-row.strong{font-weight:600}",
    ".aimeat-why-num{font:400 12px/1.45 " + mono + ";color:" + accent + "}",
    /* The two-step enrolment step (modal-two-step.js): the QR on paper with a quiet zone, the key in the
       mono face so a hand-typed copy is legible, and the backup codes as a two-column list. */
    ".aimeat-ts-qr{display:block;width:180px;height:180px;margin:0 0 12px;padding:8px;background:#fff;border:2px solid " + ink + "}",
    ".aimeat-ts-secret{font:400 12.5px/1.45 " + mono + ";color:" + ink + ";overflow-wrap:anywhere}",
    ".aimeat-ts-codes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px 12px;margin:0 0 16px;padding:0;list-style:none;",
    "font:400 14px/1.45 " + mono + ";color:" + ink + "}",
    /* A phone: less padding around and inside the frame, so the crumb's controls and the action row
       fit at 360 px with a scroll bar beside the dialog. */
    "@media (max-width:440px){.aimeat-scrim{padding:12px}.aimeat-head{padding:18px 18px 0}",
    ".aimeat-body{padding:18px 18px 22px}.aimeat-why{padding:16px 18px 20px}.aimeat-dlg{box-shadow:8px 8px 0 " + sun + "}}"
  ].join("");

  // src/static/sdk-libs/auth/auth-error.js
  function takeParam(name) {
    var url;
    try {
      url = new URL(location.href);
    } catch {
      return null;
    }
    var value = url.searchParams.get(name);
    if (!value) return null;
    url.searchParams.delete(name);
    replaceAddress(url.pathname + url.search + url.hash);
    return value;
  }
  function replaceAddress(path) {
    try {
      history.replaceState(history.state, "", path);
    } catch {
    }
  }
  function readAuthError() {
    var code = takeParam("auth_error");
    if (!code) return null;
    return /^[A-Z0-9_]{1,64}$/.test(code) ? code : "UNKNOWN";
  }
  function readAuthStep() {
    var step = takeParam("auth_step");
    return step === "second_factor" || step === "two_step_setup" || step === "key_credentials" || step === "login_link" || step === "federated_start" || step === "federated_signin" ? step : null;
  }
  function readFederatedStart() {
    var audience = takeParam("audience") || "";
    var back = takeParam("back") || "";
    if (!/^(?=[a-z0-9-]{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)+$/.test(audience)) return null;
    return { audience, back: localPath(back, "") };
  }
  function localPath(back, fallback) {
    if (typeof back !== "string" || back.charAt(0) !== "/" || !URL.canParse(back, location.origin)) return fallback;
    var url = new URL(back, location.origin);
    if (url.origin !== location.origin) return fallback;
    return url.pathname + url.search + url.hash;
  }
  function readFederatedFragment() {
    if (!/^#fed=/.test(location.hash || "")) return null;
    var params = new URLSearchParams(location.hash.slice(1));
    replaceAddress(location.pathname + location.search);
    var fed = params.get("fed") || "";
    var sig = params.get("sig") || "";
    if (!/^[A-Za-z0-9_-]{16,12000}$/.test(fed) || !sig) return null;
    try {
      var b64 = fed.replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      var bin = atob(b64);
      var bytes = new Uint8Array(bin.length);
      for (var n = 0; n < bin.length; n++) bytes[n] = bin.charCodeAt(n);
      return {
        attestation: new TextDecoder().decode(bytes),
        signature: sig,
        back: localPath(params.get("back") || "", "/")
      };
    } catch (e) {
      console.warn("[aimeat-auth] The confirmation from the home AIMEAT in the address could not be read:", e && /** @type {any} */
      e.message);
      return null;
    }
  }
  function readLoginLinkFragment() {
    if (!/^#login_link=/.test(location.hash || "")) return null;
    var params = new URLSearchParams(location.hash.slice(1));
    var token = params.get("login_link") || "";
    replaceAddress(location.pathname + location.search);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
    return { token, back: params.get("back") || "" };
  }
  function readTwoStepToken() {
    var m = /(?:^#|&)two_step=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash || "");
    if (!m) return null;
    replaceAddress(location.pathname + location.search);
    return m[1];
  }
  function authErrorText(i, code) {
    i = i || {};
    if (code === "INVALID_TOKEN") return i.authErrorUsedLink || "This sign-in link has already been used or is not valid. Ask for a new one below, or sign in another way.";
    if (code === "EXPIRED") return i.authErrorExpired || "This sign-in link has expired. Ask for a new one below.";
    if (code === "ACCOUNT_DISABLED") return i.authErrorDisabled || "This account has been deactivated. Contact the administrator of this service.";
    if (code === "SECOND_FACTOR_EXPIRED") return i.authErrorSecondFactorExpired || "The time to enter the code has run out. Sign in again.";
    if (code === "HOME_SIGN_IN_UNAVAILABLE") return i.authErrorHomeSignInUnavailable || "Your own AIMEAT runs an older version that cannot sign you in here yet. Type your full address and the password of your own AIMEAT below, and this server asks your own AIMEAT to check them.";
    if (code === "FEDERATION_AUTH_DISABLED" || code === "FEDERATION_AUTH_NOT_ALLOWED" || code === "FEDERATION_UNREACHABLE") return i.authErrorFederationClosed || "This server does not accept sign-ins from your own AIMEAT. Sign in on your own AIMEAT instead.";
    if (code === "ATTESTATION_USED" || code === "ATTESTATION_EXPIRED") return i.authErrorAttestationUsed || "The confirmation from your own AIMEAT was already used or has expired. Sign in again.";
    return i.authErrorGeneric || "Sign-in did not go through. Try again, or choose another way to sign in.";
  }
  function showAuthErrorIn(i, code) {
    var text = authErrorText(i, code);
    ["aimeat-error", "aimeat-ll-refused"].forEach(function(id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      el.style.display = "block";
    });
  }

  // src/static/sdk-libs/auth/modal-totp.js
  function onlyDigits(value) {
    return String(value || "").replace(/\D/g, "").slice(0, 6);
  }
  async function submitLinkCode(secondFactor, restoreSession) {
    var body = secondFactor.totpCode ? { totp_code: secondFactor.totpCode } : { backup_code: secondFactor.backupCode };
    var data = await api("/v1/ghii/magic-link/second-factor", { method: "POST", credentials: "include", body: JSON.stringify(body) });
    var session = await restoreSession();
    return { session, redirect: data.data && data.data.redirect || "" };
  }
  function goTo(redirect) {
    var target;
    try {
      target = new URL(redirect, location.href);
    } catch {
      return;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") return;
    if (target.href === location.href) return;
    location.assign(target.href);
  }
  function totpViewHtml(i, field) {
    return '<div id="aimeat-totp-view" class="aimeat-body" style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.totpTitle || "One more step") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.totpDesc || "Your account asks for a code. Open your authenticator app and enter the six digits it shows.") + "</p>" + field(
      i.totpCodeLabel || "Code",
      '<input id="aimeat-totp-code" class="aimeat-inp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="' + escHtml(i.codePlaceholder || "6 digits") + '">'
    ) + field(
      i.totpBackupLabel || "Backup code",
      '<input id="aimeat-totp-backup" class="aimeat-inp" autocomplete="off" maxlength="16" placeholder="' + escHtml(i.totpBackupPlaceholder || "One of your backup codes") + '">',
      '<p class="aimeat-hint">' + escHtml(i.totpBackupHint || "Use this if you cannot reach the app. Each code works once.") + "</p>"
    ) + '<div class="aimeat-actions"><button id="aimeat-totp-go" class="aimeat-go">' + escHtml(i.totpSubmit || "Sign in") + '</button><button id="aimeat-totp-back" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-totp-err" class="aimeat-err"></p></div>';
  }
  function wireTotpStep(ctx) {
    var i = ctx.i;
    var pending2 = null;
    var codeEl = (
      /** @type {any} */
      document.getElementById("aimeat-totp-code")
    );
    var backupEl = (
      /** @type {any} */
      document.getElementById("aimeat-totp-backup")
    );
    var errEl = document.getElementById("aimeat-totp-err");
    var goBtn = (
      /** @type {any} */
      document.getElementById("aimeat-totp-go")
    );
    var backBtn = document.getElementById("aimeat-totp-back");
    if (!codeEl || !backupEl || !errEl || !goBtn || !backBtn) return { openTotpStep: function() {
    }, openLinkStep: function() {
    } };
    function fail(message) {
      errEl.textContent = message;
      errEl.style.display = "block";
    }
    function forget() {
      pending2 = null;
      codeEl.value = "";
      backupEl.value = "";
    }
    codeEl.addEventListener("input", function() {
      codeEl.value = onlyDigits(codeEl.value);
      if (codeEl.value) backupEl.value = "";
    });
    backupEl.addEventListener("input", function() {
      if (backupEl.value) codeEl.value = "";
    });
    [codeEl, backupEl].forEach(function(el) {
      el.addEventListener("keydown", function(e) {
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (!goBtn.disabled) goBtn.click();
      });
    });
    backBtn.addEventListener("click", function() {
      forget();
      errEl.style.display = "none";
      ctx.showView("login");
    });
    goBtn.addEventListener("click", async function() {
      if (!pending2) {
        ctx.showView("login");
        return;
      }
      var code = onlyDigits(codeEl.value);
      var backup = backupEl.value.trim();
      errEl.style.display = "none";
      if (!code && !backup) {
        fail(i.errTotpRequired || "Enter the code from your app, or one backup code.");
        return;
      }
      if (code && code.length !== 6) {
        fail(i.errTotpSix || "The code is six digits.");
        return;
      }
      var label = i.totpSubmit || "Sign in";
      goBtn.textContent = i.working || "Working...";
      goBtn.disabled = true;
      var secondFactor = code ? { totpCode: code } : { backupCode: backup };
      try {
        if (pending2.link) {
          var done = await submitLinkCode(secondFactor, ctx.restoreSession);
          forget();
          ctx.onSuccess(done.session);
          if (done.redirect) goTo(done.redirect);
          return;
        }
        var session = await ctx.submit(pending2.username, pending2.password, secondFactor);
        forget();
        ctx.onSuccess(session);
      } catch (e) {
        if (e.code === "SECOND_FACTOR_EXPIRED") fail(authErrorText(i, e.code));
        else if (e.code === "TOTP_LOCKED") fail(e.message);
        else if (e.code === "TOTP_REPLAY") fail(i.errTotpReplay || "That code was already used. Wait for your app to show the next one.");
        else if (e.code === "INVALID_TOTP") fail(i.errTotpWrong || "That code does not match. Check the app and try again.");
        else fail(e.message);
        codeEl.value = "";
        goBtn.textContent = label;
        goBtn.disabled = false;
      }
    });
    function open(next) {
      pending2 = next;
      codeEl.value = "";
      backupEl.value = "";
      errEl.style.display = "none";
      goBtn.textContent = i.totpSubmit || "Sign in";
      goBtn.disabled = false;
      ctx.showView("totp");
      setTimeout(function() {
        codeEl.focus();
      }, 50);
    }
    return {
      /** What the step holds while it is on screen, for the language switch (modal-view-keep.js). */
      keep: function() {
        if (!pending2) return null;
        return { pending: pending2, code: codeEl.value, backup: backupEl.value };
      },
      /** Draw the step again with what keep() returned: the same sign-in waits for its code. */
      resume: function(state) {
        open(state.pending);
        codeEl.value = state.code || "";
        backupEl.value = state.backup || "";
      },
      /** The password was right and the server asked for the second factor. */
      openTotpStep: function(username, password) {
        open({ username, password });
      },
      /** An emailed sign-in link was spent and its ticket waits for the code (`?auth_step=second_factor`). */
      openLinkStep: function() {
        open({ link: true });
      }
    };
  }

  // src/static/sdk-libs/auth/modal-recovery-views.js
  function resetHelpHtml(i) {
    if (OPERATOR_CONTACT) {
      var tpl = i.resetNoEmailContact || "No email on your account? Write to the operator of this service: {email}";
      var parts = tpl.split("{email}");
      var link = '<a href="mailto:' + escHtml(OPERATOR_CONTACT) + '">' + escHtml(OPERATOR_CONTACT) + "</a>";
      return '<p id="aimeat-fpw-help" class="aimeat-hint">' + escHtml(parts[0] || "") + link + escHtml(parts.slice(1).join("")) + "</p>";
    }
    return '<p id="aimeat-fpw-help" class="aimeat-hint">' + escHtml(i.resetNoEmailNoContact || "No email on your account? This service publishes no contact address. Ask whoever gave you its address: they know who runs it.") + "</p>";
  }
  function recoveryViewsHtml(i, field) {
    return '<div id="aimeat-forgot-pw-view" class="aimeat-body" style="display:none"><form id="aimeat-fpw-step1" class="aimeat-form" novalidate><h3 class="aimeat-sub-title">' + escHtml(i.resetPasswordTitle || "Reset Password") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.resetPasswordDesc || "Enter your username to receive a reset code by email.") + "</p>" + field(i.identifierLabel || "Username or email", '<input id="aimeat-fpw-username" class="aimeat-inp" autocomplete="username" autocapitalize="none" spellcheck="false">') + '<div class="aimeat-actions"><button type="submit" id="aimeat-fpw-send" class="aimeat-go">' + escHtml(i.sendResetCode || "Send Reset Code") + '</button><button type="button" id="aimeat-fpw-back" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-fpw-msg" class="aimeat-msg"></p><p id="aimeat-fpw-err" class="aimeat-err"></p></form><form id="aimeat-fpw-step2" class="aimeat-form" novalidate style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.enterNewPasswordTitle || "Enter New Password") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.resetCodeSent || "A reset code was sent to your email. Enter it below with your new password.") + "</p>" + field(i.codeLabel || "Reset Code", '<input id="aimeat-fpw-code" class="aimeat-inp" inputmode="numeric" autocomplete="one-time-code" placeholder="' + escHtml(i.codePlaceholder || "6 digits") + '" maxlength="6">') + field(
      i.newPasswordLabel || "New Password",
      '<input id="aimeat-fpw-newpass" type="password" autocomplete="new-password" class="aimeat-inp">',
      '<p class="aimeat-hint">' + escHtml(i.passwordRule || "At least 8 characters.") + "</p>"
    ) + '<div class="aimeat-actions"><button type="submit" id="aimeat-fpw-reset" class="aimeat-go">' + escHtml(i.resetPassword || "Reset Password") + '</button><button type="button" id="aimeat-fpw-back2" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-fpw-msg2" class="aimeat-msg"></p><p id="aimeat-fpw-err2" class="aimeat-err"></p></form>' + resetHelpHtml(i) + '</div><div id="aimeat-forgot-user-view" class="aimeat-body" style="display:none"><form class="aimeat-form" novalidate><h3 class="aimeat-sub-title">' + escHtml(i.recoverUsernameTitle || "Recover Username") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.recoverUsernameDesc || "Enter the email address associated with your account.") + "</p>" + field(i.emailLabel || "Email", '<input id="aimeat-fu-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || "you@example.com") + '">') + '<div class="aimeat-actions"><button type="submit" id="aimeat-fu-send" class="aimeat-go">' + escHtml(i.sendUsername || "Send My Username") + '</button><button type="button" id="aimeat-fu-back" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-fu-msg" class="aimeat-msg"></p></form></div><div id="aimeat-email-view" class="aimeat-body" style="display:none"><form id="aimeat-em-step1" class="aimeat-form" novalidate><h3 class="aimeat-sub-title">' + escHtml(i.completeAccountTitle || "One last step") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.completeAccountDesc || "Add an email to finish setting up your account. We’ll send a verification code to confirm it.") + "</p>" + field(i.emailLabel || "Email", '<input id="aimeat-em-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || "you@example.com") + '">') + '<div class="aimeat-actions"><button type="submit" id="aimeat-em-send" class="aimeat-go">' + escHtml(i.sendVerificationCode || "Send Verification Code") + '</button><button type="button" id="aimeat-em-back" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-em-err" class="aimeat-err"></p></form><form id="aimeat-em-step2" class="aimeat-form" novalidate style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.enterCodeTitle || "Enter Verification Code") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.enterCodeDesc || "We sent a 6-digit code to your email. Enter it below to finish and sign in.") + "</p>" + field(i.codeLabel || "Verification Code", '<input id="aimeat-em-code" class="aimeat-inp" placeholder="' + escHtml(i.codePlaceholder || "6 digits") + '" maxlength="6" inputmode="numeric" autocomplete="one-time-code">') + '<div class="aimeat-actions"><button type="submit" id="aimeat-em-confirm" class="aimeat-go">' + escHtml(i.confirmAndSignIn || "Confirm & Sign In") + '</button><button type="button" id="aimeat-em-later" class="aimeat-cancel" style="display:none">' + escHtml(i.confirmLater || "Confirm later") + '</button><button type="button" id="aimeat-em-back2" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div><p id="aimeat-em-msg2" class="aimeat-msg"></p><p id="aimeat-em-err2" class="aimeat-err"></p></form></div>';
  }
  function wireRecoveryViews(ctx) {
    var i = ctx.i, api2 = ctx.api, showView = ctx.showView;
    document.getElementById("aimeat-fpw-send").addEventListener("click", async function() {
      var username = (
        /** @type {any} */
        document.getElementById("aimeat-fpw-username").value.trim().toLowerCase()
      );
      var msgEl = document.getElementById("aimeat-fpw-msg");
      var errEl = document.getElementById("aimeat-fpw-err");
      msgEl.style.display = "none";
      errEl.style.display = "none";
      if (!username) {
        errEl.textContent = i.errUserShort || "Username is required";
        errEl.style.display = "block";
        return;
      }
      try {
        await api2("/v1/ghii/password/reset-request", { method: "POST", body: JSON.stringify({ username }) });
        msgEl.textContent = i.resetCodeSent || "If your account has a verified email, a reset code was sent.";
        msgEl.style.display = "block";
        document.getElementById("aimeat-fpw-step1").style.display = "none";
        document.getElementById("aimeat-fpw-step2").style.display = "";
        window.__aimeatResetUser = username;
      } catch (e) {
        errEl.textContent = e.message;
        errEl.style.display = "block";
      }
    });
    document.getElementById("aimeat-fpw-reset").addEventListener("click", async function() {
      var code = (
        /** @type {any} */
        document.getElementById("aimeat-fpw-code").value.trim()
      );
      var newPass = (
        /** @type {any} */
        document.getElementById("aimeat-fpw-newpass").value
      );
      var msgEl = document.getElementById("aimeat-fpw-msg2");
      var errEl = document.getElementById("aimeat-fpw-err2");
      msgEl.style.display = "none";
      errEl.style.display = "none";
      if (!code) {
        errEl.textContent = i.errCodeRequired || "Enter the code.";
        errEl.style.display = "block";
        return;
      }
      if (!newPass || newPass.length < 8) {
        errEl.textContent = i.errPassWeak || "Password must be at least 8 characters";
        errEl.style.display = "block";
        return;
      }
      try {
        await api2("/v1/ghii/password/reset", { method: "POST", body: JSON.stringify({
          username: window.__aimeatResetUser || "",
          code,
          newPassword: newPass
        }) });
        msgEl.textContent = i.resetSuccess || "Password reset successful! You can now sign in.";
        msgEl.style.display = "block";
        setTimeout(function() {
          showView("login");
        }, 2e3);
      } catch (e) {
        errEl.textContent = e.message;
        errEl.style.display = "block";
      }
    });
    document.getElementById("aimeat-fu-send").addEventListener("click", async function() {
      var email = (
        /** @type {any} */
        document.getElementById("aimeat-fu-email").value.trim()
      );
      var msgEl = document.getElementById("aimeat-fu-msg");
      msgEl.style.display = "none";
      if (!email) return;
      try {
        await api2("/v1/ghii/account/recover", { method: "POST", body: JSON.stringify({ email }) });
      } catch {
      }
      msgEl.textContent = i.usernameSent || "If an account with that email exists, your username was sent.";
      msgEl.style.display = "block";
    });
    var $ = function(id) {
      return (
        /** @type {any} */
        document.getElementById(id)
      );
    };
    return {
      forgotPw: {
        keep: function() {
          return {
            step2: $("aimeat-fpw-step2").style.display !== "none",
            username: $("aimeat-fpw-username").value,
            code: $("aimeat-fpw-code").value,
            newPass: $("aimeat-fpw-newpass").value
          };
        },
        resume: function(state) {
          showView("forgot-pw");
          $("aimeat-fpw-step1").style.display = state.step2 ? "none" : "";
          $("aimeat-fpw-step2").style.display = state.step2 ? "" : "none";
          $("aimeat-fpw-username").value = state.username || "";
          $("aimeat-fpw-code").value = state.code || "";
          $("aimeat-fpw-newpass").value = state.newPass || "";
        }
      },
      forgotUser: {
        keep: function() {
          return { email: $("aimeat-fu-email").value, sent: $("aimeat-fu-msg").style.display === "block" };
        },
        resume: function(state) {
          showView("forgot-user");
          $("aimeat-fu-email").value = state.email || "";
          if (!state.sent) return;
          $("aimeat-fu-msg").textContent = i.usernameSent || "If an account with that email exists, your username was sent.";
          $("aimeat-fu-msg").style.display = "block";
        }
      }
    };
  }

  // src/static/sdk-libs/auth/modal-passkey.js
  var KEY_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="12" r="4"></circle><path d="M12 12h9M18 12v3M15 12v2"></path></svg>';
  function passkeyButtonHtml(i) {
    if (!passkeySupported()) return "";
    if (LINK_FIRST) return "";
    return '<button type="button" id="aimeat-passkey-btn" class="aimeat-oauth-btn">' + KEY_SVG + escHtml(i.passkeySignIn || "Sign in with a passkey") + '</button><p id="aimeat-passkey-hint" class="aimeat-hint">' + escHtml(i.passkeyHint || "Your fingerprint, face or screen lock. No password to remember.") + "</p>";
  }
  function wirePasskeyButton(ctx) {
    var i = ctx.i;
    var btn = (
      /** @type {any} */
      document.getElementById("aimeat-passkey-btn")
    );
    if (!btn) return;
    var errEl = document.getElementById("aimeat-error");
    btn.addEventListener("click", async function() {
      var label = i.passkeySignIn || "Sign in with a passkey";
      var nameEl = (
        /** @type {any} */
        document.getElementById("aimeat-username")
      );
      var typed = nameEl && !/[@]/.test(nameEl.value) ? nameEl.value.trim().toLowerCase() : "";
      if (errEl) errEl.style.display = "none";
      btn.textContent = i.working || "Working...";
      btn.disabled = true;
      try {
        var session = await ctx.signIn(typed || void 0);
        ctx.onSuccess(session);
      } catch (e) {
        if (e && e.code !== "PASSKEY_CANCELLED" && errEl) {
          errEl.textContent = e.code === "PASSKEY_UNKNOWN" ? i.errPasskeyUnknown || "This device is not registered here yet. Sign in another way, then add it under Account security." : e.message;
          errEl.style.display = "block";
        }
        btn.innerHTML = KEY_SVG + escHtml(label);
        btn.disabled = false;
      }
    });
  }

  // src/static/sdk-libs/auth/modal-constants.js
  var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var OWNER_NAME_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
  function passwordRefusalText(i, fallback) {
    if (PASSWORD_SIGN_IN === "operators") return i.passwordOperatorsRefused || fallback;
    return i.passwordSignInOff || fallback;
  }
  function foreignAddressText(i, address, e) {
    var noRoute = e.code === "FEDERATION_UNREACHABLE" && e.status === 400;
    if (!noRoute && e.code !== "FEDERATION_AUTH_DISABLED" && e.code !== "FEDERATION_AUTH_NOT_ALLOWED") return null;
    var name = address.substring(0, address.indexOf("@"));
    return String(i.errForeignAddress || "{address} is an account on another AIMEAT. This server has its own accounts, so you cannot sign in here with it. Write your username on this server (perhaps {name}) or your email address.").replace("{address}", address).replace("{name}", name);
  }
  function usageWatchNoteHtml(i, lang) {
    if (!USAGE_WATCH) return "";
    const page = NODE_URL + "/v1/privacy" + (lang === "fi" ? "/fi" : "") + "#usage-watch";
    return '<p class="aimeat-hint">' + escHtml(i.usageWatchNote || "This server watches how it is used, to find attacks and harmful use.") + ' <a href="' + escHtml(page) + '" target="_blank" rel="noopener">' + escHtml(i.usageWatchLink || "What it records and why") + "</a></p>";
  }
  function operatorsOnlyNoteHtml(i, passkeyShown) {
    if (PASSWORD_SIGN_IN !== "operators") return "";
    return (passkeyShown ? '<div class="aimeat-or"><span></span><b>' + escHtml(i.orLabel || "OR") + "</b><span></span></div>" : "") + '<div class="aimeat-field"><p class="aimeat-sub-desc">' + escHtml(i.passwordOperatorsOnly || "Password sign-in is only for the operators of this server.") + "</p></div>";
  }

  // src/static/sdk-libs/auth/modal-login-link.js
  function loginLinkAskHtml(i) {
    if (!EMAIL_LOGIN) return "";
    return '<a href="#" id="aimeat-login-link" class="aimeat-link">' + escHtml(i.loginLinkAsk || "Email me a sign-in link") + "</a>";
  }
  function loginLinkViewHtml(i, field, linkFirst, lang) {
    if (!EMAIL_LOGIN) return "";
    var back = linkFirst ? i.loginLinkUsePassword || "Sign in with a password" : i.backToLogin || "Back to Login";
    var first = function(key, plain, fallback) {
      return linkFirst && i[key] || i[plain] || fallback;
    };
    var said = linkFirst && (signInText("title", lang) || i.loginLinkTitleFirst);
    return '<div id="aimeat-login-link-view" class="aimeat-body" style="display:none">' + (said ? "" : '<h3 class="aimeat-sub-title">' + escHtml(first("loginLinkTitleFirst", "loginLinkTitle", "Sign in with an emailed link")) + '</h3><p class="aimeat-sub-desc">' + escHtml(first("loginLinkDescFirst", "loginLinkDesc", "Enter the email address of your account. We send a link that signs you in. It works once, for 15 minutes.")) + "</p>") + '<p id="aimeat-ll-refused" class="aimeat-err"></p>' + field(first("emailLabelFirst", "emailLabel", "Email"), '<input id="aimeat-ll-email" class="aimeat-inp" type="email" autocomplete="email" placeholder="' + escHtml(i.emailPlaceholder || "you@example.com") + '">') + '<p id="aimeat-ll-err" class="aimeat-err"></p><div class="aimeat-actions"><button id="aimeat-ll-send" class="aimeat-go">' + escHtml(first("loginLinkSendFirst", "loginLinkSend", "Send the link")) + '</button><button id="aimeat-ll-back" class="aimeat-cancel">' + escHtml(back) + '</button></div><p id="aimeat-ll-msg" class="aimeat-msg"></p>' + (linkFirst && i.loginLinkNoteFirst ? '<p class="aimeat-sub-desc">' + escHtml(i.loginLinkNoteFirst) + "</p>" : "") + (linkFirst && i.loginLinkPlacesFirst ? '<p class="aimeat-sub-desc">' + escHtml(i.loginLinkPlacesFirst) + "</p>" : "") + "</div>";
  }
  var RESEND_WAIT_MS = 60 * 1e3;
  function sendFailureText(i, failure) {
    if (!failure) return null;
    if (failure.status === 429) return i.loginLinkTooMany || "Too many sign-in links were asked for from this connection. Wait a few minutes and try again.";
    if (typeof failure.status !== "number") return i.loginLinkNotReached || "The request did not go through. Check your connection and try again.";
    return null;
  }
  function hereAddress() {
    if (inIsolatedFrame()) return "";
    if (location.protocol !== "http:" && location.protocol !== "https:") return "";
    var node = "";
    try {
      node = new URL(APEX_URL || NODE_URL).origin;
    } catch {
    }
    if (!node || location.origin === node) return location.pathname + location.search + location.hash;
    return location.href;
  }
  function wireLoginLinkStep(ctx) {
    var i = ctx.i;
    var ask2 = document.getElementById("aimeat-login-link");
    if (!ask2) return { open: function() {
    } };
    var emailEl = (
      /** @type {any} */
      document.getElementById("aimeat-ll-email")
    );
    var sendBtn = (
      /** @type {any} */
      document.getElementById("aimeat-ll-send")
    );
    var msgEl = document.getElementById("aimeat-ll-msg");
    var errEl = (
      /** @type {HTMLElement} */
      document.getElementById("aimeat-ll-err")
    );
    var refusedEl = (
      /** @type {HTMLElement} */
      document.getElementById("aimeat-ll-refused")
    );
    var label = sendBtn.textContent;
    function open() {
      var typed = (
        /** @type {any} */
        document.getElementById("aimeat-username")
      );
      if (typed && EMAIL_RE.test(typed.value.trim()) && !emailEl.value) emailEl.value = typed.value.trim();
      msgEl.style.display = "none";
      errEl.style.display = "none";
      ctx.showView("login-link");
      setTimeout(function() {
        emailEl.focus();
      }, 30);
    }
    ask2.addEventListener("click", function(e) {
      e.preventDefault();
      open();
    });
    document.getElementById("aimeat-ll-back").addEventListener("click", function(e) {
      e.preventDefault();
      ctx.showView("login");
    });
    async function send() {
      var email = emailEl.value.trim();
      if (!email) {
        emailEl.focus();
        return;
      }
      errEl.style.display = "none";
      if (!EMAIL_RE.test(email)) {
        errEl.textContent = String(i.errLinkNotEmail || "That is not an email address. Write your whole email address, for example {example}.").replace("{example}", i.emailPlaceholder || "you@example.com");
        errEl.style.display = "block";
        msgEl.style.display = "none";
        emailEl.focus();
        return;
      }
      sendBtn.textContent = i.working || "Working...";
      sendBtn.disabled = true;
      msgEl.style.display = "none";
      var body = { email, lang: currentModalLang() };
      var back = typeof ctx.redirect === "string" && ctx.redirect ? ctx.redirect : hereAddress();
      if (back) body.redirect = back;
      var failure = null;
      try {
        await ctx.api("/v1/ghii/magic-link", { method: "POST", body: JSON.stringify(body) });
      } catch (e) {
        failure = e;
      }
      var notSent = sendFailureText(i, failure);
      if (notSent) {
        errEl.textContent = notSent;
        errEl.style.display = "block";
        sendBtn.textContent = label;
        sendBtn.disabled = false;
        return;
      }
      refusedEl.style.display = "none";
      if (typeof ctx.onSent === "function") ctx.onSent();
      msgEl.textContent = i.loginLinkSent || "If an account here has this verified address, we sent a sign-in link to it. Check your inbox.";
      msgEl.style.display = "block";
      waitBeforeNext(Date.now() + RESEND_WAIT_MS);
    }
    var waitTimer = null;
    var waitUntil = 0;
    function waitBeforeNext(until) {
      waitUntil = until;
      clearInterval(waitTimer);
      waitTimer = null;
      function tick() {
        var left = Math.ceil((waitUntil - Date.now()) / 1e3);
        if (left <= 0 || !document.body.contains(sendBtn)) {
          clearInterval(waitTimer);
          waitTimer = null;
          sendBtn.disabled = false;
          sendBtn.textContent = i.loginLinkSendAgain || "Send again";
          return false;
        }
        sendBtn.disabled = true;
        sendBtn.textContent = String(i.loginLinkSendAgainIn || "Send again in {s} s").replace("{s}", String(left));
        return true;
      }
      if (tick()) waitTimer = setInterval(tick, 1e3);
    }
    sendBtn.addEventListener("click", send);
    emailEl.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (!sendBtn.disabled) send();
    });
    var first = ctx.openFirst;
    if (first && !first.linkFirstOpened) {
      first.linkFirstOpened = true;
      open();
    }
    return {
      open,
      /** The typed address and whether the link was sent, for the language switch (modal-view-keep.js). */
      keep: function() {
        return { email: emailEl.value, sent: msgEl.style.display === "block", waitUntil };
      },
      /** Draw the step again with what keep() returned, the sent line in this drawing's words. Sends nothing. */
      resume: function(state) {
        open();
        emailEl.value = state.email || "";
        if (!state.sent) return;
        msgEl.textContent = i.loginLinkSent || "If an account here has this verified address, we sent a sign-in link to it. Check your inbox.";
        msgEl.style.display = "block";
        waitBeforeNext(state.waitUntil || 0);
      }
    };
  }

  // src/static/sdk-libs/auth/signup-state.js
  var inProgress = false;
  function markSignupInProgress(on2) {
    inProgress = !!on2;
  }
  function signupInProgress() {
    return inProgress;
  }

  // src/static/sdk-libs/auth/modal-fields.js
  function captureInputs() {
    var g = function(id) {
      var el = (
        /** @type {any} */
        document.getElementById(id)
      );
      return el ? el.value : "";
    };
    return {
      u: g("aimeat-username"),
      p: g("aimeat-password"),
      ru: g("aimeat-reg-username"),
      rp: g("aimeat-reg-password"),
      rd: g("aimeat-reg-displayname"),
      re: g("aimeat-reg-email")
    };
  }
  function restoreInputs(vals) {
    var s = function(id, val) {
      var el = (
        /** @type {any} */
        document.getElementById(id)
      );
      if (!el || !val) return;
      el.value = val;
      try {
        el.dispatchEvent(new Event("input"));
      } catch {
      }
    };
    s("aimeat-username", vals.u);
    s("aimeat-password", vals.p);
    s("aimeat-reg-username", vals.ru);
    s("aimeat-reg-password", vals.rp);
    s("aimeat-reg-displayname", vals.rd);
    s("aimeat-reg-email", vals.re);
  }
  function wireUsernameRules() {
    var regUser = (
      /** @type {any} */
      document.getElementById("aimeat-reg-username")
    );
    var rulesEl = document.getElementById("aimeat-reg-rules");
    function syncUsernameRules() {
      if (!regUser || !rulesEl) return;
      var raw = String(regUser.value || "");
      var clean = raw.toLowerCase().replace(/[^a-z0-9-]/g, "");
      if (clean !== raw) {
        var pos = Math.max(0, (regUser.selectionStart == null ? raw.length : regUser.selectionStart) - (raw.length - clean.length));
        regUser.value = clean;
        try {
          regUser.setSelectionRange(pos, pos);
        } catch {
        }
      }
      rulesEl.classList.toggle("on", clean.length > 0);
      var met = {
        len: clean.length >= 3 && clean.length <= 64,
        chars: clean.length > 0,
        edges: /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(clean)
      };
      rulesEl.querySelectorAll(".aimeat-rule").forEach(function(r) {
        r.classList.toggle("ok", !!met[r.getAttribute("data-rule") || ""]);
      });
    }
    if (regUser) regUser.addEventListener("input", syncUsernameRules);
  }
  function wireEnterSubmits() {
    [
      ["aimeat-username", "aimeat-go-btn"],
      ["aimeat-password", "aimeat-go-btn"],
      ["aimeat-reg-username", "aimeat-reg-btn"],
      ["aimeat-reg-email", "aimeat-reg-btn"],
      ["aimeat-reg-password", "aimeat-reg-btn"],
      ["aimeat-reg-displayname", "aimeat-reg-btn"]
    ].forEach(function(pair) {
      var el = document.getElementById(pair[0]);
      if (!el) return;
      el.addEventListener("keydown", function(e) {
        if (e.key !== "Enter") return;
        e.preventDefault();
        var btn = (
          /** @type {any} */
          document.getElementById(pair[1])
        );
        if (btn && !btn.disabled) btn.click();
      });
    });
  }

  // src/static/sdk-libs/auth/modal-two-step.js
  function onlyDigits2(value) {
    return String(value || "").replace(/\D/g, "").slice(0, 6);
  }
  function goTo2(redirect) {
    var target;
    try {
      target = new URL(redirect, location.href);
    } catch {
      return;
    }
    if (target.protocol !== "https:" && target.protocol !== "http:") return;
    if (target.href === location.href) return;
    location.assign(target.href);
  }
  function twoStepViewHtml(i, field) {
    return '<div id="aimeat-two-step-view" class="aimeat-body" style="display:none"><div id="aimeat-ts-setup"><h3 class="aimeat-sub-title">' + escHtml(i.twoStepTitle || "Set up two-step sign-in") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.twoStepWhy || "The operator of this server requires two-step sign-in for your account.") + '</p><p class="aimeat-sub-desc">' + escHtml(i.twoStepScan || "Scan the QR code with your authenticator app, or type the key into the app.") + '</p><img id="aimeat-ts-qr" class="aimeat-ts-qr" alt="' + escHtml(i.twoStepQrAlt || "QR code for your authenticator app") + '" style="display:none"><p class="aimeat-hint">' + escHtml(i.twoStepKeyLabel || "Key") + ': <code id="aimeat-ts-secret" class="aimeat-ts-secret"></code></p>' + field(
      i.twoStepCodeLabel || "Code from the app",
      '<input id="aimeat-ts-code" class="aimeat-inp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="' + escHtml(i.codePlaceholder || "6 digits") + '">'
    ) + '<div class="aimeat-actions"><button id="aimeat-ts-go" class="aimeat-go">' + escHtml(i.twoStepConfirm || "Confirm") + '</button><button id="aimeat-ts-back" class="aimeat-cancel">' + escHtml(i.backToLogin || "Back to Login") + '</button></div></div><div id="aimeat-ts-done" style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.twoStepCodesTitle || "Save your backup codes") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.twoStepCodesDesc || "Each code signs you in once if you cannot use your phone. You see them only now, so save them somewhere safe.") + '</p><ul id="aimeat-ts-codes" class="aimeat-ts-codes"></ul><div class="aimeat-actions"><button id="aimeat-ts-continue" class="aimeat-go">' + escHtml(i.twoStepCodesDone || "I saved them, continue") + '</button></div></div><p id="aimeat-ts-err" class="aimeat-err"></p></div>';
  }
  function wireTwoStepStep(ctx) {
    var i = ctx.i;
    var token = null;
    var finished = null;
    var $ = function(id) {
      return (
        /** @type {any} */
        document.getElementById(id)
      );
    };
    var setupEl = $("aimeat-ts-setup"), doneEl = $("aimeat-ts-done"), qrEl = $("aimeat-ts-qr"), secretEl = $("aimeat-ts-secret");
    var codeEl = $("aimeat-ts-code"), goBtn = $("aimeat-ts-go"), backBtn = $("aimeat-ts-back"), errEl = $("aimeat-ts-err");
    var codesEl = $("aimeat-ts-codes"), continueBtn = $("aimeat-ts-continue");
    if (!setupEl || !doneEl || !codeEl || !goBtn || !backBtn || !errEl || !codesEl || !continueBtn) return { open: function() {
    } };
    function fail(message) {
      errEl.textContent = message;
      errEl.style.display = "block";
    }
    function expiredText() {
      return i.twoStepExpired || "The time to set up two-step sign-in has run out. Sign in again.";
    }
    var rawSecret = "";
    if (secretEl) secretEl.addEventListener("copy", function(e) {
      var sel = String(window.getSelection && window.getSelection() || "");
      if (!rawSecret || !e.clipboardData) return;
      e.clipboardData.setData("text/plain", sel.replace(/\s+/g, "") || rawSecret);
      e.preventDefault();
    });
    codeEl.addEventListener("input", function() {
      codeEl.value = onlyDigits2(codeEl.value);
    });
    codeEl.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (!goBtn.disabled) goBtn.click();
    });
    backBtn.addEventListener("click", function() {
      token = null;
      errEl.style.display = "none";
      ctx.showView("login");
    });
    goBtn.addEventListener("click", async function() {
      if (!token) {
        ctx.showView("login");
        return;
      }
      var code = onlyDigits2(codeEl.value);
      errEl.style.display = "none";
      if (code.length !== 6) {
        fail(i.errTotpSix || "The code is six digits.");
        return;
      }
      var label = i.twoStepConfirm || "Confirm";
      goBtn.textContent = i.working || "Working...";
      goBtn.disabled = true;
      try {
        finished = await api("/v1/ghii/login/two-step/finish", {
          method: "POST",
          credentials: "include",
          body: JSON.stringify({ setup_token: token, code })
        });
        token = null;
        var codes = finished.data && finished.data.backup_codes || [];
        codesEl.innerHTML = codes.map(function(c) {
          return "<li><code>" + escHtml(String(c)) + "</code></li>";
        }).join("");
        setupEl.style.display = "none";
        doneEl.style.display = "";
        setTimeout(function() {
          continueBtn.focus();
        }, 50);
      } catch (e) {
        if (e.code === "SETUP_TOKEN_EXPIRED") {
          token = null;
          fail(expiredText());
        } else if (e.code === "TOTP_LOCKED") fail(e.message);
        else if (e.code === "INVALID_TOTP") fail(i.errTotpWrong || "That code does not match. Check the app and try again.");
        else fail(e.message);
        codeEl.value = "";
      } finally {
        goBtn.textContent = label;
        goBtn.disabled = false;
      }
    });
    continueBtn.addEventListener("click", async function() {
      if (!finished) {
        ctx.showView("login");
        return;
      }
      var answer = finished;
      finished = null;
      continueBtn.disabled = true;
      try {
        var session = await ctx.adopt(answer);
        ctx.onSuccess(session);
        var back = answer.data && answer.data.redirect;
        if (back) goTo2(back);
      } catch (e) {
        continueBtn.disabled = false;
        fail(e.message);
      }
    });
    function open(setupToken) {
      token = setupToken;
      finished = null;
      codeEl.value = "";
      errEl.style.display = "none";
      setupEl.style.display = "";
      doneEl.style.display = "none";
      if (qrEl) qrEl.style.display = "none";
      if (secretEl) secretEl.textContent = "";
      rawSecret = "";
      ctx.showView("two-step");
      api("/v1/ghii/login/two-step/start", { method: "POST", body: JSON.stringify({ setup_token: setupToken }) }).then(function(r) {
        var d = r.data || {};
        if (qrEl && typeof d.qr_data_url === "string" && d.qr_data_url.indexOf("data:image/") === 0) {
          qrEl.src = d.qr_data_url;
          qrEl.style.display = "";
        }
        rawSecret = String(d.secret || "");
        if (secretEl) secretEl.textContent = rawSecret.replace(/(.{4})(?=.)/g, "$1 ");
        setTimeout(function() {
          codeEl.focus();
        }, 50);
      }).catch(function(e) {
        if (e.code === "SETUP_TOKEN_EXPIRED") {
          token = null;
          fail(expiredText());
        } else fail(e.message);
      });
    }
    function showCodes(answer) {
      var codes = answer && answer.data && answer.data.backup_codes || [];
      codesEl.innerHTML = codes.map(function(c) {
        return "<li><code>" + escHtml(String(c)) + "</code></li>";
      }).join("");
    }
    return {
      open,
      /** What the step holds while it is on screen, for the language switch (modal-view-keep.js). */
      keep: function() {
        var view = $("aimeat-two-step-view");
        if (!view || view.style.display === "none" || !token && !finished) return null;
        return {
          token,
          finished,
          secret: rawSecret,
          code: codeEl.value,
          qr: qrEl && qrEl.style.display !== "none" ? String(qrEl.src || "") : ""
        };
      },
      /** Draw the step again with what keep() returned. The node is asked again only when its key had not arrived yet. */
      resume: function(state) {
        if (!state.finished && !state.secret) {
          if (state.token) open(state.token);
          return;
        }
        token = state.token;
        finished = state.finished;
        rawSecret = state.secret || "";
        errEl.style.display = "none";
        if (qrEl && state.qr.indexOf("data:image/") === 0) {
          qrEl.src = state.qr;
          qrEl.style.display = "";
        }
        if (secretEl) secretEl.textContent = rawSecret.replace(/(.{4})(?=.)/g, "$1 ");
        codeEl.value = state.code || "";
        setupEl.style.display = finished ? "none" : "";
        doneEl.style.display = finished ? "" : "none";
        if (finished) showCodes(finished);
        ctx.showView("two-step");
      }
    };
  }

  // src/static/sdk-libs/auth/modal-key-credentials.js
  function goTo3(target) {
    var url;
    try {
      url = new URL(target, location.href);
    } catch (e) {
      console.warn("[aimeat-auth] The place to continue to is not an address:", e && /** @type {Error} */
      e.message);
      return false;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.href === location.href) return false;
    location.assign(url.href);
    return true;
  }
  function keyCredentialsViewHtml(i, field) {
    var copy = escHtml(i.keyCredCopy || "Copy");
    return '<div id="aimeat-key-view" class="aimeat-body" style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.keyCredTitle || "Your sign-in details") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.keyCredDesc || "The access code you received no longer works. From now on, sign in with this username and password. Save the password now: it is shown only here.") + '</p><p id="aimeat-kc-agents" class="aimeat-hint" style="display:none">' + escHtml(i.keyCredAgentKeys || "Before this sign-in, an email address was confirmed with the access code, and an agent key for this account was given out then. That key no longer works.") + '</p><p class="aimeat-hint">' + escHtml(i.usernameLabel || "Username") + ': <code id="aimeat-kc-user" class="aimeat-ts-secret"></code> <button type="button" class="aimeat-cancel" data-kc-copy="aimeat-kc-user">' + copy + '</button></p><p class="aimeat-hint">' + escHtml(i.passwordLabel || "Password") + ': <code id="aimeat-kc-pass" class="aimeat-ts-secret" style="font-size:16px"></code> <button type="button" class="aimeat-cancel" data-kc-copy="aimeat-kc-pass">' + copy + '</button></p><div id="aimeat-kc-passkey"' + (passkeySupported() ? "" : ' style="display:none"') + '><h4 class="aimeat-sub-title" style="margin-top:28px">' + escHtml(i.keyCredPasskeyTitle || "Sign in without a password") + '</h4><p class="aimeat-sub-desc">' + escHtml(i.keyCredPasskeyDesc || "Add this device, and you sign in with your fingerprint, face or screen lock.") + '</p><div class="aimeat-actions"><button type="button" id="aimeat-kc-passkey-add" class="aimeat-cancel">' + escHtml(i.keyCredPasskeyAdd || "Add this device") + '</button></div><p id="aimeat-kc-passkey-msg" class="aimeat-hint" style="display:none"></p></div><h4 class="aimeat-sub-title" style="margin-top:28px">' + escHtml(i.keyCredEmailTitle || "Your email address") + '</h4><p id="aimeat-kc-email-now" class="aimeat-sub-desc"></p><div id="aimeat-kc-email-ask">' + field(i.emailLabel || "Email", '<input id="aimeat-kc-email" class="aimeat-inp" type="email" autocomplete="email">') + '<div class="aimeat-actions"><button type="button" id="aimeat-kc-email-send" class="aimeat-cancel">' + escHtml(i.sendVerificationCode || "Send Verification Code") + '</button></div></div><div id="aimeat-kc-email-code-step" style="display:none">' + field(i.keyCredEmailCode || "Code from the email", '<input id="aimeat-kc-email-code" class="aimeat-inp" inputmode="numeric" autocomplete="one-time-code" maxlength="6">') + '<div class="aimeat-actions"><button type="button" id="aimeat-kc-email-confirm" class="aimeat-cancel">' + escHtml(i.keyCredEmailConfirm || "Confirm address") + '</button></div></div><p id="aimeat-kc-email-msg" class="aimeat-hint" style="display:none"></p><div class="aimeat-actions"><button type="button" id="aimeat-kc-done" class="aimeat-go">' + escHtml(i.keyCredDone || "I saved the password, continue") + '</button></div><p id="aimeat-kc-err" class="aimeat-err"></p></div>';
  }
  function wireKeyCredentialsStep(ctx) {
    var i = ctx.i;
    var $ = function(id) {
      return (
        /** @type {any} */
        document.getElementById(id)
      );
    };
    var view = $("aimeat-key-view");
    if (!view) return { open: function() {
    } };
    var jwt = "", continueTo = (
      /** @type {string | null} */
      null
    ), verificationId = "";
    var errEl = $("aimeat-kc-err"), emailMsg = $("aimeat-kc-email-msg");
    function say(el, message) {
      el.textContent = message;
      el.style.display = "block";
    }
    view.querySelectorAll("[data-kc-copy]").forEach(function(btn) {
      btn.addEventListener("click", function() {
        var text = ($(btn.getAttribute("data-kc-copy")) || {}).textContent || "";
        Promise.resolve().then(function() {
          return navigator.clipboard.writeText(text);
        }).then(function() {
          btn.textContent = i.keyCredCopied || "Copied";
        }).catch(function(e) {
          console.warn("[aimeat-auth] Copy to the clipboard failed:", e && e.message);
        });
      });
    });
    function showAddress() {
      authApi("/v1/ghii/me", jwt).then(function(me) {
        var d = me && me.data || {};
        var email = d.notification_email || "";
        var proven = !!d.email_verified_at && email;
        $("aimeat-kc-email-now").textContent = proven ? String(i.keyCredEmailNow || "Sign-in links and password resets go to {email}. If this address is not yours, enter your own.").replace("{email}", email) : i.keyCredEmailNone || "This account has no confirmed email address. Enter yours, so you can sign in with an emailed link and reset the password if you forget it.";
        if (!proven && email) $("aimeat-kc-email").value = email;
      }).catch(function(e) {
        console.warn("[aimeat-auth] The account address could not be read:", e && e.message);
      });
    }
    $("aimeat-kc-passkey-add").addEventListener("click", function() {
      var btn = $("aimeat-kc-passkey-add"), msg = $("aimeat-kc-passkey-msg");
      btn.disabled = true;
      passkeyAdd(jwt, "").then(function() {
        say(msg, i.keyCredPasskeyAdded || "Added. Next time you can sign in with this device.");
        btn.style.display = "none";
      }).catch(function(e) {
        if (e && e.code !== "PASSKEY_CANCELLED") say(msg, e.message);
        btn.disabled = false;
      });
    });
    $("aimeat-kc-email-send").addEventListener("click", function() {
      var email = String($("aimeat-kc-email").value || "").trim();
      if (!email) {
        $("aimeat-kc-email").focus();
        return;
      }
      var btn = $("aimeat-kc-email-send");
      btn.disabled = true;
      authApi("/v1/ghii/email/verify", jwt, { method: "POST", body: JSON.stringify({ email }) }).then(function(r) {
        verificationId = r.data && r.data.verification_id || "";
        $("aimeat-kc-email-ask").style.display = "none";
        $("aimeat-kc-email-code-step").style.display = "";
        emailMsg.style.display = "none";
        setTimeout(function() {
          $("aimeat-kc-email-code").focus();
        }, 50);
      }).catch(function(e) {
        say(emailMsg, e.message);
      }).finally(function() {
        btn.disabled = false;
      });
    });
    $("aimeat-kc-email-confirm").addEventListener("click", function() {
      var code = String($("aimeat-kc-email-code").value || "").replace(/\D/g, "");
      if (!code) {
        $("aimeat-kc-email-code").focus();
        return;
      }
      var btn = $("aimeat-kc-email-confirm");
      btn.disabled = true;
      authApi("/v1/ghii/email/confirm", jwt, { method: "POST", body: JSON.stringify({ verification_id: verificationId, code }) }).then(function() {
        $("aimeat-kc-email-code-step").style.display = "none";
        say(emailMsg, i.keyCredEmailDone || "Confirmed. This is now your address.");
        showAddress();
      }).catch(function(e) {
        say(emailMsg, e.message);
      }).finally(function() {
        btn.disabled = false;
      });
    });
    $("aimeat-kc-done").addEventListener("click", function() {
      var target = continueTo;
      jwt = "";
      continueTo = null;
      shown = null;
      $("aimeat-kc-pass").textContent = "";
      ctx.onDone();
      if (target) goTo3(target);
    });
    var shown = (
      /** @type {any} */
      null
    );
    function open(details) {
      shown = details;
      jwt = details.jwt;
      continueTo = details.continueTo || null;
      errEl.style.display = "none";
      $("aimeat-kc-user").textContent = details.credentials.username;
      $("aimeat-kc-pass").textContent = details.credentials.password;
      $("aimeat-kc-agents").style.display = details.credentials.agent_keys_ended > 0 ? "" : "none";
      ctx.showView("key");
      showAddress();
    }
    return {
      open,
      /** What the step holds while it is on screen, for the language switch (modal-view-keep.js). */
      keep: function() {
        if (!shown || view.style.display === "none") return null;
        var hidden = function(id) {
          return $(id).style.display === "none";
        };
        return {
          details: { credentials: shown.credentials, jwt, continueTo },
          verificationId,
          email: $("aimeat-kc-email").value,
          code: $("aimeat-kc-email-code").value,
          // 'ask' before a code was sent, 'code' while one is awaited, 'done' once the address is confirmed.
          phase: !hidden("aimeat-kc-email-code-step") ? "code" : hidden("aimeat-kc-email-ask") ? "done" : "ask",
          passkeyAdded: hidden("aimeat-kc-passkey-add")
        };
      },
      /** Draw the step again with what keep() returned, in this drawing's words. Sends nothing. */
      resume: function(state) {
        open(state.details);
        verificationId = state.verificationId || "";
        $("aimeat-kc-email").value = state.email || "";
        $("aimeat-kc-email-code").value = state.code || "";
        if (state.phase !== "ask") $("aimeat-kc-email-ask").style.display = "none";
        if (state.phase === "code") $("aimeat-kc-email-code-step").style.display = "";
        if (state.phase === "done") say(emailMsg, i.keyCredEmailDone || "Confirmed. This is now your address.");
        if (state.passkeyAdded) {
          $("aimeat-kc-passkey-add").style.display = "none";
          say($("aimeat-kc-passkey-msg"), i.keyCredPasskeyAdded || "Added. Next time you can sign in with this device.");
        }
      }
    };
  }

  // src/static/sdk-libs/auth/modal-link-confirm.js
  var HOLD_MS = 15 * 60 * 1e3;
  var pending = null;
  function heldLoginLink() {
    if (pending && Date.now() - pending.at > HOLD_MS) pending = null;
    return pending ? pending.link : null;
  }
  function linkConfirmViewHtml(i) {
    return '<div id="aimeat-link-confirm-view" class="aimeat-body" style="display:none"><h3 class="aimeat-sub-title">' + escHtml(i.linkConfirmTitle || "Sign in with your link") + '</h3><p class="aimeat-sub-desc">' + escHtml(i.linkConfirmDesc || "Press the button to sign in on this device. The link works once.") + '</p><form id="aimeat-lc-form" class="aimeat-lc-form" method="POST" action="' + escHtml(NODE_URL + "/v1/ghii/magic-link/open") + '"><input type="hidden" name="token" id="aimeat-lc-token"><input type="hidden" name="redirect" id="aimeat-lc-redirect"><div class="aimeat-actions"><button type="submit" id="aimeat-lc-go" class="aimeat-go">' + escHtml(i.linkConfirmGo || "Sign in") + "</button></div></form></div>";
  }
  function wireLinkConfirmStep(ctx) {
    var i = ctx.i;
    var form = document.getElementById("aimeat-lc-form");
    var tokenEl = (
      /** @type {any} */
      document.getElementById("aimeat-lc-token")
    );
    var backEl = (
      /** @type {any} */
      document.getElementById("aimeat-lc-redirect")
    );
    var goBtn = (
      /** @type {any} */
      document.getElementById("aimeat-lc-go")
    );
    var held = null;
    function open(link) {
      if (!link || !link.token) return;
      held = link;
      if (!pending || pending.link.token !== link.token) pending = { link, at: Date.now() };
      tokenEl.value = link.token;
      backEl.value = link.back || "";
      ctx.showView("link-confirm");
      setTimeout(function() {
        if (goBtn && goBtn.focus) goBtn.focus();
      }, 30);
    }
    if (form) {
      form.addEventListener("submit", function() {
        pending = null;
        goBtn.textContent = i.working || "Working...";
        goBtn.disabled = true;
      });
    }
    return {
      open,
      /** The link this step holds, for the language switch (modal-view-keep.js). */
      keep: function() {
        return held;
      },
      resume: function(state) {
        open(state);
      }
    };
  }

  // src/static/sdk-libs/auth/modal-federated.js
  var FED_PENDING_KEY = "aimeat-fed-start";
  var FED_PENDING_MS = 10 * 60 * 1e3;
  function keepPendingFederatedStart(req) {
    try {
      sessionStorage.setItem(FED_PENDING_KEY, JSON.stringify({ audience: req.audience, back: req.back || "", at: Date.now() }));
    } catch (e) {
      console.warn("[aimeat-auth] The sign-in request could not be kept in this tab:", e && /** @type {any} */
      e.message);
    }
  }
  function takePendingFederatedStart() {
    var raw;
    try {
      raw = sessionStorage.getItem(FED_PENDING_KEY);
      sessionStorage.removeItem(FED_PENDING_KEY);
    } catch (e) {
      console.warn("[aimeat-auth] The kept sign-in request could not be read from this tab:", e && /** @type {any} */
      e.message);
      return null;
    }
    if (!raw) return null;
    try {
      var req = JSON.parse(raw);
      if (!req || typeof req.audience !== "string" || Date.now() - Number(req.at) > FED_PENDING_MS) return null;
      return { audience: req.audience, back: typeof req.back === "string" ? req.back : "" };
    } catch (e) {
      console.warn("[aimeat-auth] The kept sign-in request was not readable and was dropped:", e && /** @type {any} */
      e.message);
      return null;
    }
  }
  function federatedStartViewHtml(i) {
    return '<div id="aimeat-fed-start-view" class="aimeat-body" style="display:none"><h3 class="aimeat-sub-title" id="aimeat-fs-title">' + escHtml(i.fedStartTitle || "Sign in on another AIMEAT") + '</h3><p class="aimeat-sub-desc" id="aimeat-fs-desc"></p><div class="aimeat-actions"><button type="button" id="aimeat-fs-go" class="aimeat-go">' + escHtml(i.fedStartGo || "Continue") + '</button><button type="button" id="aimeat-fs-cancel" class="aimeat-cancel">' + escHtml(i.fedStartCancel || "Cancel") + '</button></div><p id="aimeat-fs-error" class="aimeat-err"></p></div>';
  }
  function wireFederatedStartStep(ctx) {
    var i = ctx.i;
    var desc = document.getElementById("aimeat-fs-desc");
    var err = document.getElementById("aimeat-fs-error");
    var go = (
      /** @type {any} */
      document.getElementById("aimeat-fs-go")
    );
    var cancel = document.getElementById("aimeat-fs-cancel");
    var held = null;
    var consentToMake = null;
    function say(text) {
      if (!err) return;
      err.textContent = text || "";
      err.style.display = text ? "block" : "none";
    }
    function open(req) {
      if (!req || !req.audience) return;
      held = req;
      consentToMake = null;
      say("");
      if (desc) desc.textContent = (i.fedStartDesc || "{node} asks your own AIMEAT to confirm who you are. Your password stays here, and {node} gets only a signed confirmation that it is you.").split("{node}").join(req.audience);
      go.textContent = i.fedStartGo || "Continue";
      go.disabled = false;
      ctx.showView("fed-start");
      setTimeout(function() {
        if (go && go.focus) go.focus();
      }, 30);
    }
    async function attest() {
      var jwt = ctx.jwt();
      if (!jwt || !held) return;
      takePendingFederatedStart();
      go.disabled = true;
      go.textContent = i.working || "Working...";
      say("");
      try {
        if (consentToMake) {
          await ctx.authApi("/v1/consent", jwt, { method: "POST", body: JSON.stringify(consentToMake) });
          consentToMake = null;
        }
        var body = { audience: held.audience };
        if (held.back) body.back = held.back;
        var r = await ctx.authApi("/v1/federation/auth/attest", jwt, { method: "POST", body: JSON.stringify(body) });
        location.href = r.data.continue_url;
      } catch (e) {
        var d = (
          /** @type {any} */
          e && e.details
        );
        if (e && e.code === "CONSENT_REQUIRED" && d && d.consent) {
          consentToMake = d.consent;
          say((i.fedStartConsent || "You have not allowed {node} to sign you in yet. Press the button to allow it. You can remove the permission later on the Access and security tab of your profile.").split("{node}").join(held.audience));
          go.textContent = i.fedStartAllow || "Allow and continue";
        } else {
          say(e && e.message || i.authErrorGeneric || "Sign-in did not go through.");
          go.textContent = i.fedStartGo || "Continue";
        }
        go.disabled = false;
      }
    }
    if (go) go.addEventListener("click", function() {
      attest();
    });
    if (cancel) cancel.addEventListener("click", function() {
      takePendingFederatedStart();
      held = null;
      ctx.onCancel();
    });
    return {
      open,
      /** The request this step holds, for the language switch (modal-view-keep.js). */
      keep: function() {
        return held;
      },
      resume: function(state) {
        open(state);
      }
    };
  }

  // src/static/sdk-libs/auth/modal-email-step.js
  function wireEmailStep(ctx) {
    var i = ctx.i, api2 = ctx.api, auth2 = ctx.auth, showView = ctx.showView;
    var finishLogin = ctx.finishLogin, twoStepAsked = ctx.twoStepAsked, totpStep = ctx.totpStep;
    var pendingEmailLogin = null;
    function openEmailCompletion(user, pass, hasEmail, mode, displayName, prefillEmail, optional) {
      pendingEmailLogin = { username: user, password: pass, mode: mode || "attach", displayName: displayName || user, hasEmail: !!hasEmail, optional: !!optional };
      showView("email");
      document.getElementById("aimeat-em-step1").style.display = "";
      document.getElementById("aimeat-em-step2").style.display = "none";
      var later = document.getElementById("aimeat-em-later");
      if (later) later.style.display = pendingEmailLogin.optional ? "" : "none";
      var codeDesc = document.querySelector("#aimeat-em-step2 p");
      if (codeDesc) {
        codeDesc.textContent = pendingEmailLogin.optional ? i.enterCodeDescOptional || "We sent a 6-digit code to your email. Enter it to confirm the address, or confirm it later in your settings." : i.enterCodeDesc || "We sent a 6-digit code to your email. Enter it below to finish and sign in.";
        if (pendingEmailLogin.mode === "register") {
          codeDesc.textContent += " " + (i.registerCodeOrLink || "If the address already has an account here, the mail has a sign-in link to that account instead of a code.");
        }
      }
      var emailInput = (
        /** @type {any} */
        document.getElementById("aimeat-em-email")
      );
      emailInput.value = prefillEmail || "";
      var titleEl = document.querySelector("#aimeat-em-step1 h3");
      var desc = document.querySelector("#aimeat-em-step1 p");
      if (pendingEmailLogin.mode === "register") {
        if (titleEl) titleEl.textContent = i.registerEmailTitle || "Add your email";
        if (desc) desc.textContent = i.registerEmailDesc || "Enter your email to create your account. We’ll send a verification code to confirm it.";
      } else {
        if (titleEl) titleEl.textContent = i.completeAccountTitle || "One last step";
        if (desc) {
          desc.textContent = hasEmail ? i.completeAccountDescResend || "Confirm your email to finish signing in. We’ll send a verification code. Edit the address if it’s wrong." : i.completeAccountDesc || "Add an email to finish setting up your account. We’ll send a verification code to confirm it.";
        }
      }
      document.getElementById("aimeat-em-err").style.display = "none";
      if (prefillEmail) {
        sendEmailCode();
        return;
      }
      setTimeout(function() {
        emailInput.focus();
      }, 50);
    }
    function attachEmail(pending2, email) {
      return api2("/v1/ghii/login/attach-email", {
        method: "POST",
        body: JSON.stringify({ username: pending2.username, password: pending2.password, email })
      });
    }
    async function sendEmailCode() {
      var email = (
        /** @type {any} */
        document.getElementById("aimeat-em-email").value.trim()
      );
      var errEl = document.getElementById("aimeat-em-err");
      errEl.style.display = "none";
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        errEl.textContent = i.errEmailInvalid || "Please enter a valid email address.";
        errEl.style.display = "block";
        return;
      }
      if (!pendingEmailLogin) {
        showView("login");
        return;
      }
      var btn = (
        /** @type {any} */
        document.getElementById("aimeat-em-send")
      );
      btn.textContent = i.working || "Working...";
      btn.disabled = true;
      var pending2 = pendingEmailLogin;
      try {
        var res;
        if (pending2.mode === "register") {
          res = await api2("/v1/ghii", {
            method: "POST",
            credentials: "include",
            body: JSON.stringify({
              username: pending2.username,
              display_name: pending2.displayName,
              password: pending2.password,
              email,
              // The account's locale, so the verification code arrives in the language the
              // person is reading right now. Without it every account was created locale-less
              // and every system email fell back to English (UX-remake v3, measured).
              locale: currentModalLang()
            })
          }).catch(function(e) {
            if (e.code !== "NAME_TAKEN") throw e;
            return attachEmail(pending2, email).catch(function(e2) {
              if (e2.code === "ALREADY_VERIFIED") return null;
              throw e;
            });
          });
          if (res === null) {
            try {
              await auth2.loginWithPassword(pending2.username, pending2.password);
            } catch (le) {
              if (twoStepAsked(le)) return;
              if (le.code !== "TOTP_REQUIRED") throw le;
              totpStep.openTotpStep(pending2.username, pending2.password);
              return;
            }
            pendingEmailLogin = null;
            finishLogin();
            return;
          }
        } else {
          res = await attachEmail(pending2, email);
        }
        pending2.verificationId = res.data && res.data.verification_id;
        document.getElementById("aimeat-em-step1").style.display = "none";
        document.getElementById("aimeat-em-step2").style.display = "";
        setTimeout(function() {
          document.getElementById("aimeat-em-code").focus();
        }, 50);
      } catch (e) {
        var emailRefusal = e.code === "EMAIL_TAKEN" ? i.errEmailTaken || "That email is already in use on another account. Give another address." : (e.code === "VALIDATION_ERROR" || e.code === "INVALID_INPUT") && /email/i.test(JSON.stringify(e.details || "") + " " + (e.message || "")) ? i.errEmailInvalid || "Please enter a valid email address." : "";
        if (emailRefusal && pending2.optional && ctx.refuseEmail) {
          pendingEmailLogin = null;
          ctx.refuseEmail(emailRefusal);
          return;
        }
        errEl.textContent = e.code === "NAME_TAKEN" ? i.errNameTaken || "That username is taken. If it is yours, sign in instead." : emailRefusal || e.message;
        errEl.style.display = "block";
      } finally {
        btn.textContent = i.sendVerificationCode || "Send Verification Code";
        btn.disabled = false;
      }
    }
    document.getElementById("aimeat-em-send").addEventListener("click", sendEmailCode);
    var laterBtn = document.getElementById("aimeat-em-later");
    if (laterBtn) laterBtn.addEventListener("click", async function() {
      if (!pendingEmailLogin || !pendingEmailLogin.optional) {
        showView("login");
        return;
      }
      var errEl = document.getElementById("aimeat-em-err2");
      errEl.style.display = "none";
      var btn = (
        /** @type {any} */
        laterBtn
      );
      btn.disabled = true;
      try {
        await auth2.loginWithPassword(pendingEmailLogin.username, pendingEmailLogin.password);
        pendingEmailLogin = null;
        finishLogin();
      } catch (e) {
        if (twoStepAsked(e)) {
          pendingEmailLogin = null;
          return;
        }
        if (e.code === "TOTP_REQUIRED") {
          totpStep.openTotpStep(pendingEmailLogin.username, pendingEmailLogin.password);
          return;
        }
        errEl.textContent = e.message;
        errEl.style.display = "block";
      } finally {
        btn.disabled = false;
      }
    });
    document.getElementById("aimeat-em-confirm").addEventListener("click", async function() {
      var code = (
        /** @type {any} */
        document.getElementById("aimeat-em-code").value.trim()
      );
      var msgEl = document.getElementById("aimeat-em-msg2");
      var errEl = document.getElementById("aimeat-em-err2");
      msgEl.style.display = "none";
      errEl.style.display = "none";
      if (!code) {
        errEl.textContent = i.errCodeRequired || "Enter the verification code.";
        errEl.style.display = "block";
        return;
      }
      if (!pendingEmailLogin) {
        showView("login");
        return;
      }
      var btn = (
        /** @type {any} */
        document.getElementById("aimeat-em-confirm")
      );
      btn.textContent = i.working || "Working...";
      btn.disabled = true;
      try {
        await api2("/v1/ghii/verify-email", {
          method: "POST",
          body: JSON.stringify({ verification_id: pendingEmailLogin.verificationId, code })
        });
        msgEl.textContent = i.emailVerifiedSigningIn || "Verified! Signing you in...";
        msgEl.style.display = "block";
        await auth2.loginWithPassword(pendingEmailLogin.username, pendingEmailLogin.password);
        pendingEmailLogin = null;
        finishLogin();
      } catch (e) {
        if (twoStepAsked(e)) {
          pendingEmailLogin = null;
          return;
        }
        errEl.textContent = e.message;
        errEl.style.display = "block";
        btn.textContent = i.confirmAndSignIn || "Confirm & Sign In";
        btn.disabled = false;
      }
    });
    return {
      open: openEmailCompletion,
      /** What the step holds while it is on screen, for the language switch; null when it is not. */
      keep: function() {
        if (!pendingEmailLogin) return null;
        var val = function(id) {
          var el = (
            /** @type {any} */
            document.getElementById(id)
          );
          return el ? el.value : "";
        };
        var step2 = (
          /** @type {any} */
          document.getElementById("aimeat-em-step2")
        );
        return {
          pending: pendingEmailLogin,
          step2: !!step2 && step2.style.display !== "none",
          email: val("aimeat-em-email"),
          code: val("aimeat-em-code")
        };
      },
      /** Draw the step again with what keep() returned. Sends nothing: a code already sent stays valid. */
      resume: function(state) {
        var p = state.pending;
        openEmailCompletion(p.username, p.password, p.hasEmail, p.mode, p.displayName, void 0, p.optional);
        pendingEmailLogin.verificationId = p.verificationId;
        document.getElementById("aimeat-em-email").value = state.email || "";
        if (!state.step2) return;
        document.getElementById("aimeat-em-step1").style.display = "none";
        document.getElementById("aimeat-em-step2").style.display = "";
        document.getElementById("aimeat-em-code").value = state.code || "";
      }
    };
  }

  // src/static/sdk-libs/auth/modal-view-keep.js
  var VIEWS = {
    "forgot-pw": "aimeat-forgot-pw-view",
    "forgot-user": "aimeat-forgot-user-view",
    email: "aimeat-email-view",
    totp: "aimeat-totp-view",
    "two-step": "aimeat-two-step-view",
    key: "aimeat-key-view",
    "login-link": "aimeat-login-link-view",
    "link-confirm": "aimeat-link-confirm-view",
    "fed-start": "aimeat-fed-start-view"
  };
  function viewOnScreen() {
    for (var name in VIEWS) {
      var el = (
        /** @type {any} */
        document.getElementById(VIEWS[name])
      );
      if (el && el.style && el.style.display !== "none") return name;
    }
    return "login";
  }
  function keepView(steps) {
    var view = viewOnScreen();
    var step = steps[view];
    return { view, state: step && typeof step.keep === "function" ? step.keep() : null };
  }
  function resumeView(steps, kept2) {
    if (!kept2 || kept2.view === "login" || kept2.state == null) return;
    var step = steps[kept2.view];
    if (step && typeof step.resume === "function") step.resume(kept2.state);
  }

  // src/static/sdk-libs/auth/modal-band.js
  var ink2 = "var(--aimeat-ink)";
  var wordmark2 = "var(--font-wordmark,'Archivo Black','Archivo',system-ui,sans-serif)";
  function bandLetters(text) {
    return Math.max(1, Array.from(String(text || "")).length);
  }
  function bandOpenHtml(anim) {
    var b = SIGN_IN_BAND;
    if (!b) return "";
    var letters = Array.from(b.text).map(function(ch) {
      return "<span>" + (ch === " " ? "&nbsp;" : escHtml(ch)) + "</span>";
    }).join("");
    var label = b.text ? ' role="note" aria-label="' + escHtml(b.text) + '"' : ' aria-hidden="true"';
    return '<div class="aimeat-frame' + (anim ? " aimeat-in" : "") + '"><div class="aimeat-band' + (b.image ? " aimeat-band--image" : "") + '"' + label + ">" + (b.image ? '<img class="aimeat-band-img" src="' + escHtml(b.image) + '" alt="" aria-hidden="true">' : "") + (b.text ? '<span class="aimeat-band-word" aria-hidden="true">' + letters + "</span>" : "") + "</div>";
  }
  function bandCloseHtml() {
    return SIGN_IN_BAND ? "</div>" : "";
  }
  function bandCss() {
    var b = SIGN_IN_BAND;
    if (!b) return "";
    return [
      // The frame carries the dialog's place on the page and its entrance; the dialog inside it neither.
      ".aimeat-frame{--aimeat-band-w:128px;--aimeat-band-n:" + bandLetters(b.text) + ";display:flex;align-items:stretch;",
      "margin:auto;width:100%;max-width:calc(420px + var(--aimeat-band-w));box-sizing:border-box}",
      ".aimeat-frame.aimeat-in{animation:aimeatModalIn .3s ease}",
      ".aimeat-frame .aimeat-dlg{margin:0;flex:1 1 auto;min-width:0;max-width:420px}",
      ".aimeat-frame .aimeat-dlg.aimeat-in{animation:none}",
      // The band shares the dialog's ink frame on three sides; its right edge is the dialog's left one.
      // The two colours were checked as #RRGGBB in config.js.
      ".aimeat-band{flex:0 0 var(--aimeat-band-w);box-sizing:border-box;border:3px solid " + ink2 + ";border-right:0;",
      "container-type:size;display:flex;align-items:center;justify-content:center;overflow:hidden;",
      "background:" + b.background + ";color:" + b.color + "}",
      // Upright letters one under the other, one line each. The first size is for a browser without
      // container units.
      ".aimeat-band-word{display:flex;flex-direction:column;align-items:center;white-space:nowrap;text-transform:uppercase;",
      "font-family:" + wordmark2 + ";font-weight:400;line-height:1;letter-spacing:0;font-size:48px;",
      "font-size:min(calc(92cqh / var(--aimeat-band-n)), 80cqw)}",
      ".aimeat-band-word span{display:block}",
      // The picture whole, in place of the letters; the background fills what it leaves.
      ".aimeat-band-img{display:block;width:100%;height:100%;object-fit:contain;object-position:center}",
      ".aimeat-band--image .aimeat-band-word{display:none}",
      // A phone: the band lies across the top of the dialog, the word on one line, a long name smaller;
      // the picture only when there is no word, cropped to the strip.
      "@media (max-width:560px){.aimeat-frame{flex-direction:column;max-width:420px}",
      ".aimeat-band{flex:0 0 auto;height:56px;border-right:3px solid " + ink2 + ";border-bottom:0;container-type:inline-size}",
      ".aimeat-band-word{flex-direction:row;gap:.14em;font-size:30px;font-size:min(30px, calc(100cqw / var(--aimeat-band-n)))}",
      b.text ? ".aimeat-band--image .aimeat-band-img{display:none}.aimeat-band--image .aimeat-band-word{display:flex}" : ".aimeat-band-img{object-fit:cover}",
      "}"
    ].join("");
  }

  // src/static/sdk-libs/auth/modal.js
  var NODE_HOST = (function() {
    try {
      return new URL(NODE_URL).host;
    } catch {
      return typeof location !== "undefined" && location.host || "";
    }
  })();
  function providerButtonsHtml(i, lang) {
    if (!AUTH_PROVIDERS.length) return "";
    return '<div class="aimeat-providers">' + AUTH_PROVIDERS.map(function(p) {
      return '<button type="button" class="aimeat-oauth-btn" data-provider="' + escHtml(p.id) + '">' + (PROVIDER_ICONS[p.id] || "") + escHtml(i[p.i18nKey] || p.label) + "</button>";
    }).join("") + usageWatchNoteHtml(i, lang) + '<div class="aimeat-or"><span></span><b>' + escHtml(i.orLabel || "OR") + "</b><span></span></div></div>";
  }
  function showLoginModal2(opts, renderBtn, onClosed) {
    if (signupInProgress()) return;
    if (!opts.loginLink && !opts.authError && !opts.secondFactorLink && !opts.twoStepSetup && !opts.keyCredentials && !opts.federatedStart && opts.tab !== "register") {
      var heldLink = heldLoginLink();
      if (heldLink) opts.loginLink = heldLink;
    }
    var i = opts.i18n || {};
    var lang = currentModalLang();
    var signInOnly = !!opts.signInOnly;
    var noRegister = signInOnly || PASSWORD_SIGN_IN !== "on", passwordOff = PASSWORD_SIGN_IN === "off";
    var tab = opts.tab === "register" && !noRegister ? "register" : "signin", linkFirst = opts.linkFirst === void 0 ? LINK_FIRST : !!opts.linkFirst;
    const old = document.getElementById("aimeat-modal");
    if (old) old.remove();
    const modal = document.createElement("div");
    modal.id = "aimeat-modal";
    if (typeof onClosed === "function") {
      var removeModal = modal.remove.bind(modal);
      modal.remove = function() {
        removeModal();
        onClosed();
      };
    }
    var steps = {};
    var pageLangSwitch = !!(document.querySelector && document.querySelector("#aimeat-lang-switch, .lang-btn[data-lang], .topnav-center .lang-btn"));
    if (pageLangSwitch && typeof window !== "undefined" && window.addEventListener) {
      var followPage = function(e) {
        if (!document.body.contains(modal)) {
          window.removeEventListener("lang-change", followPage);
          window.removeEventListener("aimeat-lang-change", followPage);
          return;
        }
        var next = e && e.detail && (e.detail.locale || e.detail.lang);
        if (next && MODAL_LANGS.indexOf(next) >= 0) switchLang(next);
      };
      window.addEventListener("lang-change", followPage);
      window.addEventListener("aimeat-lang-change", followPage);
    }
    function switchLang(next) {
      if (next === lang) return;
      writeLang(next);
      var vals = captureInputs();
      var kept2 = keepView(steps);
      loadModalI18n(next).then(function(fresh) {
        lang = next;
        if (fresh && Object.keys(fresh).length) i = fresh;
        render(false);
        restoreInputs(vals);
        resumeView(steps, kept2);
      });
    }
    function busyOrAway() {
      var body = document.getElementById("aimeat-modal-body"), away = !!body && body.style.display === "none";
      var press = document.getElementById("aimeat-link-confirm-view");
      if (away && press && press.style.display !== "none" && steps["link-confirm"] && steps["link-confirm"].keep()) {
        opts.loginLink = steps["link-confirm"].keep();
        return !!modal.querySelector("button:disabled");
      }
      if (away && linkFirst && !opts.linkFirstRedrawn) {
        opts.linkFirstRedrawn = true;
        opts.linkFirstOpened = false;
        away = false;
      }
      return away || !!modal.querySelector("button:disabled");
    }
    function render(anim) {
      modal.innerHTML = buildModalInner(i, lang, anim, tab);
      wireModal();
      if (opts.authError) showAuthErrorIn(i, opts.authError);
    }
    document.body.appendChild(modal);
    render(true);
    loadModalI18n(lang).then(function(fresh) {
      if (!fresh || !Object.keys(fresh).length) return;
      var differs = false;
      for (var k in fresh) {
        if (Object.prototype.hasOwnProperty.call(fresh, k) && fresh[k] !== i[k]) {
          differs = true;
          break;
        }
      }
      if (!differs) return;
      i = fresh;
      if (busyOrAway()) return;
      var vals = captureInputs();
      render(false);
      restoreInputs(vals);
    });
    function buildModalInner(i2, lang2, anim, tab2) {
      var isReg = tab2 === "register";
      function rule(key, text) {
        return '<div class="aimeat-rule" data-rule="' + key + '">' + RULE_MARKS + "<span>" + escHtml(text) + "</span></div>";
      }
      function field(label, input, hint, opt) {
        var idm = /\bid="([^"]+)"/.exec(input);
        return '<div class="aimeat-field"><label class="aimeat-label"' + (idm ? ' for="' + idm[1] + '"' : "") + "><span>" + escHtml(label) + "</span>" + (opt ? '<span class="aimeat-opt">' + escHtml(opt) + "</span>" : "") + "</label>" + input + (hint || "") + "</div>";
      }
      return "<style>" + MODAL_CSS + bandCss() + '</style><div class="aimeat-scrim">' + bandOpenHtml(anim) + '<div class="aimeat-dlg' + (anim ? " aimeat-in" : "") + '"><div class="aimeat-head"><div class="aimeat-crumb"><div class="aimeat-brand"><span class="aimeat-mark">AIME' + HEART_SVG + "<b>AT</b></span>" + (NODE_HOST ? '<span class="aimeat-host">' + escHtml(NODE_HOST) + " /</span>" : "") + '</div><div class="aimeat-crumb-right">' + (pageLangSwitch ? "" : '<div class="aimeat-langsw" role="group" aria-label="' + escHtml(i2.switchLanguage || "Language") + '">' + MODAL_LANGS.map(function(l) {
        return '<button type="button" class="aimeat-lang' + (lang2 === l ? " active" : "") + '" data-lang="' + l + '">' + l.toUpperCase() + "</button>";
      }).join("") + "</div>") + '<button type="button" id="aimeat-close-btn" class="aimeat-close" aria-label="' + escHtml(i2.closeDialog || "Close") + '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13"></path></svg></button></div></div><h2 class="aimeat-headline">' + escHtml(isReg ? i2.headlineNew || "Welcome in." : signInText("title", lang2) || (signInOnly || linkFirst) && i2.loginLinkTitleFirst || i2.headlineReturning || "Welcome back.") + '</h2><p class="aimeat-line">' + escHtml(opts.line || (isReg ? i2.lineNew || "Pick a username and password." : signInText("line", lang2) || (signInOnly || linkFirst) && i2.loginLinkDescFirst || i2.descReturning || "Enter the username or email you signed up with.")) + "</p>" + (noRegister ? "" : '<div class="aimeat-tabs" role="tablist"><button type="button" role="tab" class="aimeat-tab' + (isReg ? "" : " active") + '" data-tab="signin" aria-selected="' + (isReg ? "false" : "true") + '">' + escHtml(i2.tabSignIn || "Sign in") + '</button><button type="button" role="tab" class="aimeat-tab' + (isReg ? " active" : "") + '" data-tab="register" aria-selected="' + (isReg ? "true" : "false") + '">' + escHtml(i2.tabRegister || "Create account") + "</button></div>") + '</div><div id="aimeat-modal-body" class="aimeat-body">' + providerButtonsHtml(i2, lang2) + '<div id="aimeat-tab-signin"' + (isReg ? ' style="display:none"' : "") + ">" + passkeyButtonHtml(i2) + '<form id="aimeat-pw-form" class="aimeat-form" novalidate' + (passwordOff ? ' style="display:none"' : "") + ">" + operatorsOnlyNoteHtml(i2, !!passkeyButtonHtml(i2)) + field(
        i2.identifierLabel || "Username or email",
        '<input id="aimeat-username" class="aimeat-inp" autocomplete="username" autocapitalize="none" spellcheck="false">'
      ) + field(
        i2.passwordLabel || "Password",
        '<input id="aimeat-password" type="password" autocomplete="current-password" class="aimeat-inp">'
      ) + '<div class="aimeat-actions"><button type="submit" id="aimeat-go-btn" class="aimeat-go">' + escHtml(i2.signInOnlyBtn || "Sign in") + '</button><button type="button" id="aimeat-cancel-btn" class="aimeat-cancel">' + escHtml(i2.cancelBtn || "Cancel") + '</button></div></form><p id="aimeat-error" class="aimeat-err"></p>' + (passwordOff ? '<p class="aimeat-hint">' + escHtml(i2.passwordSignInOff || "This server does not use passwords. Sign in with a passkey, your organisation's sign-in or a sign-in link sent to your email.") + "</p>" : "") + '<div class="aimeat-links"><a href="#" id="aimeat-forgot-pw" class="aimeat-link"' + (passwordOff ? ' style="display:none"' : "") + ">" + escHtml(i2.forgotPassword || "Forgot password?") + '</a><a href="#" id="aimeat-forgot-user" class="aimeat-link"' + (signInOnly || passwordOff ? ' style="display:none"' : "") + ">" + escHtml(i2.forgotUsername || "Forgot username?") + "</a>" + loginLinkAskHtml(i2) + '</div></div><div id="aimeat-tab-register"' + (isReg ? "" : ' style="display:none"') + '><form id="aimeat-reg-form" class="aimeat-form" novalidate>' + field(
        i2.usernameLabel || "Username",
        '<input id="aimeat-reg-username" class="aimeat-inp" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64"><div id="aimeat-reg-rules" class="aimeat-rules">' + rule("len", i2.usernameRuleLength || "3 to 64 characters") + rule("chars", i2.usernameRuleChars || "Letters a to z, digits and hyphens") + rule("edges", i2.usernameRuleEdges || "Starts and ends with a letter or digit") + "</div>",
        '<p class="aimeat-hint">' + escHtml(i2.usernameLowercase || "Capital letters become lowercase.") + " " + escHtml(i2.usernameHint || "This becomes your permanent name here.") + "</p>"
      ) + (EMAIL_REQUIRED ? field(
        i2.emailLabel || "Email",
        '<input id="aimeat-reg-email" type="email" autocomplete="email" class="aimeat-inp" placeholder="you@example.com">',
        '<p class="aimeat-hint">' + escHtml(i2.registerEmailHint || "We send a 6-digit code here to confirm the address. You can sign in with it later.") + "</p>"
      ) : EMAIL_LOGIN ? field(
        i2.emailLabel || "Email",
        '<input id="aimeat-reg-email" type="email" autocomplete="email" class="aimeat-inp" placeholder="' + escHtml(i2.emailPlaceholder || "you@example.com") + '">',
        '<p class="aimeat-hint">' + escHtml(i2.registerEmailOptionalHint || "A forgotten password can be reset only through an email. We send a code here to confirm the address.") + "</p>",
        i2.displayNameOptional || "optional"
      ) : "") + field(
        i2.passwordLabel || "Password",
        '<input id="aimeat-reg-password" type="password" autocomplete="new-password" class="aimeat-inp">',
        '<p class="aimeat-hint">' + escHtml(i2.passwordRule || "At least 8 characters.") + "</p>"
      ) + field(
        i2.displayNameLabel || "Display Name",
        '<input id="aimeat-reg-displayname" class="aimeat-inp" autocomplete="name">',
        '<p class="aimeat-hint">' + escHtml(i2.displayNameWhy || "Worth filling in: without it, your username is the name everyone sees.") + "</p>",
        i2.displayNameOptional || "optional"
      ) + (EMAIL_REQUIRED || EMAIL_LOGIN ? "" : '<p class="aimeat-hint">' + escHtml(i2.registerNoEmailNote || "Add an email later in your settings: without one, a forgotten password cannot be reset.") + "</p>") + (AUTH_PROVIDERS.length ? "" : usageWatchNoteHtml(i2, lang2)) + '<div class="aimeat-actions"><button type="submit" id="aimeat-reg-btn" class="aimeat-go">' + escHtml(i2.createAccountBtn || "Create account") + '</button><button type="button" id="aimeat-reg-cancel-btn" class="aimeat-cancel">' + escHtml(i2.cancelBtn || "Cancel") + '</button></div><p id="aimeat-reg-error" class="aimeat-err"></p></form></div></div>' + recoveryViewsHtml(i2, field) + loginLinkViewHtml(i2, field, linkFirst, lang2) + linkConfirmViewHtml(i2) + federatedStartViewHtml(i2) + totpViewHtml(i2, field) + twoStepViewHtml(i2, field) + keyCredentialsViewHtml(i2, field) + '<div id="aimeat-why" class="aimeat-why"' + (isReg ? "" : ' style="display:none"') + '><h4 class="aimeat-why-title">' + escHtml(i2.whyHeading || "Included in your account") + '</h4><div class="aimeat-why-row"><span class="aimeat-why-num">01</span><span>' + escHtml(i2.whyMemory || "A private memory of your own, which only you open with your password") + '</span></div><div class="aimeat-why-row"><span class="aimeat-why-num">02</span><span>' + escHtml(i2.whyAgentsNow || "Your AI connects here, remembers you and works on your behalf") + '</span></div><div class="aimeat-why-row"><span class="aimeat-why-num">03</span><span>' + escHtml(i2.whyOwn || "The account is yours: you decide who sees what, and you can remove any AI you connected") + '</span></div><div class="aimeat-why-row strong"><span class="aimeat-why-num">04</span><span>' + escHtml(i2.whyMorsels || "Your own AI-built apps and agents work for you: your own AI operating system.") + "</span></div></div></div>" + bandCloseHtml() + "</div>";
    }
    function wireModal() {
      modal.querySelectorAll(".aimeat-lang").forEach(function(b) {
        b.addEventListener("click", function() {
          switchLang(b.getAttribute("data-lang"));
        });
      });
      ["aimeat-cancel-btn", "aimeat-reg-cancel-btn", "aimeat-close-btn"].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener("click", function() {
          modal.remove();
        });
      });
      function holdsTypedInput() {
        if (
          /** @type {any} */
          (document.getElementById("aimeat-key-view") || {}).style?.display === ""
        ) return true;
        var inputs = modal.querySelectorAll(".aimeat-inp");
        for (var k = 0; k < inputs.length; k++) if (
          /** @type {any} */
          inputs[k].value
        ) return true;
        return false;
      }
      var scrim = modal.querySelector(".aimeat-scrim");
      if (scrim) guardInk(scrim);
      if (scrim) scrim.addEventListener("mousedown", function(e) {
        if (e.target === scrim && !holdsTypedInput()) modal.remove();
      });
      function onKey(e) {
        if (!document.body.contains(modal)) {
          document.removeEventListener("keydown", onKey);
          return;
        }
        if (e.key === "Escape" && !holdsTypedInput()) modal.remove();
      }
      document.addEventListener("keydown", onKey);
      modal.querySelectorAll(".aimeat-tab").forEach(function(b) {
        b.addEventListener("click", function() {
          var next = b.getAttribute("data-tab");
          if (next === tab) return;
          var vals = captureInputs();
          tab = next;
          render(false);
          restoreInputs(vals);
          var focusId = tab === "register" ? "aimeat-reg-username" : "aimeat-username";
          setTimeout(function() {
            var el = document.getElementById(focusId);
            if (el) el.focus();
          }, 30);
        });
      });
      wireUsernameRules();
      modal.querySelectorAll(".aimeat-oauth-btn").forEach(function(btn) {
        btn.addEventListener("click", function() {
          var id = btn.getAttribute("data-provider") || "";
          if (!/^[a-z0-9_-]+(?::[a-z0-9_-]+)?$/i.test(id)) return;
          var back = encodeURIComponent(location.pathname + location.search + location.hash);
          location.href = NODE_URL + "/v1/ghii/login/" + id.split(":").join("/") + "?redirect=" + back;
        });
      });
      function showView(view) {
        document.getElementById("aimeat-modal-body").style.display = view === "login" ? "" : "none";
        document.getElementById("aimeat-forgot-pw-view").style.display = view === "forgot-pw" ? "" : "none";
        document.getElementById("aimeat-forgot-user-view").style.display = view === "forgot-user" ? "" : "none";
        document.getElementById("aimeat-email-view").style.display = view === "email" ? "" : "none";
        document.getElementById("aimeat-totp-view").style.display = view === "totp" ? "" : "none";
        document.getElementById("aimeat-two-step-view").style.display = view === "two-step" ? "" : "none";
        document.getElementById("aimeat-key-view").style.display = view === "key" ? "" : "none";
        var ll = document.getElementById("aimeat-login-link-view");
        if (ll) ll.style.display = view === "login-link" ? "" : "none";
        document.getElementById("aimeat-link-confirm-view").style.display = view === "link-confirm" ? "" : "none";
        document.getElementById("aimeat-fed-start-view").style.display = view === "fed-start" ? "" : "none";
        var step = view === "totp" || view === "two-step" || view === "key" || view === "link-confirm" || view === "fed-start" || view === "forgot-pw" || view === "forgot-user";
        modal.querySelectorAll(".aimeat-headline, .aimeat-line, .aimeat-tabs").forEach(function(el) {
          el.style.display = step ? "none" : "";
        });
      }
      function finishLogin() {
        var s = (
          /** @type {any} */
          typeof auth.getSession === "function" ? auth.getSession() : null
        );
        var kc = s && s._keyCredentials;
        if (kc && kc.password) {
          s._keyCredentials = null;
          keyStep.open({ credentials: kc, jwt: s.jwt });
          return;
        }
        if (pendingFed) {
          var fedNext = pendingFed;
          pendingFed = null;
          fedStart.open(fedNext);
          return;
        }
        modal.remove();
        renderBtn();
      }
      var keyStep = wireKeyCredentialsStep({ i, showView, onDone: function() {
        modal.remove();
        renderBtn();
      } });
      if (opts.keyCredentials) {
        var owed = opts.keyCredentials;
        opts.keyCredentials = null;
        keyStep.open(owed);
      }
      wirePasskeyButton({
        i,
        signIn: function(username) {
          return auth.signInWithPasskey(username);
        },
        onSuccess: finishLogin
      });
      var linkStep = wireLoginLinkStep({ i, api, showView, redirect: opts.redirect, openFirst: linkFirst && tab === "signin" ? opts : null, onSent: function() {
        opts.authError = null;
      } });
      var linkConfirm = wireLinkConfirmStep({ i, showView });
      if (opts.loginLink) {
        var checkedLink = opts.loginLink;
        opts.loginLink = null;
        linkConfirm.open(checkedLink);
      }
      var pendingFed = null;
      var fedStart = wireFederatedStartStep({
        i,
        showView,
        authApi,
        jwt: function() {
          var fs = (
            /** @type {any} */
            auth.getSession()
          );
          return fs && fs.jwt || null;
        },
        onCancel: function() {
          modal.remove();
          renderBtn();
        }
      });
      if (opts.federatedStart) {
        var fedReq = opts.federatedStart;
        opts.federatedStart = null;
        var signedIn = (
          /** @type {any} */
          auth.getSession()
        );
        if (signedIn && signedIn.jwt) fedStart.open(fedReq);
        else pendingFed = fedReq;
      }
      var totpStep = wireTotpStep({
        i,
        showView,
        submit: function(user, pass, secondFactor) {
          return auth.loginWithPassword(user, pass, secondFactor);
        },
        restoreSession: restoreSessionFromCookie,
        onSuccess: finishLogin
      });
      if (opts.secondFactorLink) {
        opts.secondFactorLink = false;
        totpStep.openLinkStep();
      }
      var twoStep = wireTwoStepStep({ i, showView, adopt: function(data) {
        return auth.adoptLoginAnswer(data);
      }, onSuccess: finishLogin });
      function twoStepAsked(e) {
        if (!e || e.code !== "TWO_STEP_SETUP_REQUIRED" || !e.details || !e.details.setup_token) return false;
        twoStep.open(e.details.setup_token);
        return true;
      }
      if (opts.twoStepSetup) {
        var setupToken = opts.twoStepSetup;
        opts.twoStepSetup = null;
        twoStep.open(setupToken);
      }
      function refuseEmail(text) {
        showView("login");
        var errEl = document.getElementById("aimeat-reg-error");
        if (errEl) {
          errEl.textContent = text;
          errEl.style.display = "block";
        }
        var el = (
          /** @type {any} */
          document.getElementById("aimeat-reg-email")
        );
        if (el) setTimeout(function() {
          el.focus();
        }, 30);
      }
      var emailStep = wireEmailStep({ i, api, auth, showView, finishLogin, twoStepAsked, totpStep, refuseEmail });
      var openEmailCompletion = emailStep.open;
      function valueOf(id) {
        var el = (
          /** @type {any} */
          document.getElementById(id)
        );
        return el ? String(el.value || "").trim() : "";
      }
      function fillIfEmpty(id, v) {
        var el = (
          /** @type {any} */
          document.getElementById(id)
        );
        if (el && v && !el.value) el.value = v;
      }
      document.getElementById("aimeat-forgot-pw").addEventListener("click", function(e) {
        e.preventDefault();
        var typed = valueOf("aimeat-username");
        if (typed) fillIfEmpty("aimeat-fpw-username", typed.toLowerCase());
        showView("forgot-pw");
        document.getElementById("aimeat-fpw-step1").style.display = "";
        document.getElementById("aimeat-fpw-step2").style.display = "none";
      });
      document.getElementById("aimeat-forgot-user").addEventListener("click", function(e) {
        e.preventDefault();
        var typed = valueOf("aimeat-username");
        if (EMAIL_RE.test(typed)) fillIfEmpty("aimeat-fu-email", typed);
        showView("forgot-user");
      });
      ["aimeat-fpw-back", "aimeat-fpw-back2", "aimeat-fu-back", "aimeat-em-back", "aimeat-em-back2"].forEach(function(id) {
        document.getElementById(id).addEventListener("click", function() {
          if (id === "aimeat-fpw-back" || id === "aimeat-fpw-back2") fillIfEmpty("aimeat-username", valueOf("aimeat-fpw-username"));
          showView("login");
        });
      });
      modal.querySelectorAll("form.aimeat-form").forEach(function(f) {
        f.addEventListener("submit", function(ev) {
          ev.preventDefault();
        });
      });
      var recovery = wireRecoveryViews({ i, api, showView });
      steps = {
        key: keyStep,
        "two-step": twoStep,
        totp: totpStep,
        "login-link": linkStep,
        "link-confirm": linkConfirm,
        "fed-start": fedStart,
        email: emailStep,
        "forgot-pw": recovery.forgotPw,
        "forgot-user": recovery.forgotUser
      };
      wireEnterSubmits();
      function releaseBtn(id, label) {
        var b = (
          /** @type {any} */
          document.getElementById(id)
        );
        if (!b) return;
        b.textContent = label;
        b.disabled = false;
      }
      document.getElementById("aimeat-go-btn").addEventListener("click", async () => {
        const raw = (
          /** @type {any} */
          document.getElementById("aimeat-username").value.trim().toLowerCase()
        );
        const password = (
          /** @type {any} */
          document.getElementById("aimeat-password").value
        );
        const errEl = document.getElementById("aimeat-error");
        const signInLabel = i.signInOnlyBtn || "Sign in";
        errEl.style.display = "none";
        const isEmail = EMAIL_RE.test(raw);
        let isFederated = false;
        let localName = raw;
        if (!isEmail && raw.includes("@")) {
          const nodePart = raw.substring(raw.indexOf("@") + 1);
          if (nodePart && nodePart !== NODE_ID) isFederated = true;
          else localName = raw.substring(0, raw.indexOf("@"));
        }
        if (!raw || !isEmail && localName.length < 3) {
          errEl.textContent = i.errIdentifierRequired || i.errUserShort || "Enter your username or email.";
          errEl.style.display = "block";
          return;
        }
        var homeNode = isFederated ? raw.substring(raw.indexOf("@") + 1) : "";
        function signInAtHome() {
          var back = encodeURIComponent(location.pathname + location.search + location.hash);
          location.href = NODE_URL + "/v1/ghii/login/federated/start?home=" + encodeURIComponent(homeNode) + "&back=" + back;
        }
        if (isFederated && !(password && opts.authError === "HOME_SIGN_IN_UNAVAILABLE")) {
          signInAtHome();
          return;
        }
        if (!password) {
          errEl.textContent = i.errPassRequired || "Enter your password.";
          errEl.style.display = "block";
          return;
        }
        const btn = (
          /** @type {any} */
          document.getElementById("aimeat-go-btn")
        );
        btn.textContent = isFederated ? i.connectingHome || "Connecting to your AIMEAT..." : i.working || "Working...";
        btn.disabled = true;
        try {
          await auth.loginWithPassword(isEmail || isFederated ? raw : localName, password);
          finishLogin();
        } catch (e) {
          if (isFederated && e.code === "FEDERATED_SIGN_IN_AT_HOME") {
            signInAtHome();
            return;
          }
          if (e.code === "EMAIL_NOT_VERIFIED" && !isFederated) {
            releaseBtn("aimeat-go-btn", signInLabel);
            openEmailCompletion(localName, password, !!(e.details && e.details.has_email));
            return;
          }
          if (e.code === "TOTP_REQUIRED") {
            releaseBtn("aimeat-go-btn", signInLabel);
            totpStep.openTotpStep(isEmail || isFederated ? raw : localName, password);
            return;
          }
          if (twoStepAsked(e)) {
            releaseBtn("aimeat-go-btn", signInLabel);
            return;
          }
          if (e.code === "TOTP_LOCKED") {
            errEl.textContent = e.message;
            errEl.style.display = "block";
            releaseBtn("aimeat-go-btn", signInLabel);
            return;
          }
          const foreign = isFederated ? foreignAddressText(i, raw, e) : null;
          errEl.textContent = foreign ? foreign : e.message.includes("Invalid username or password") ? i.errWrongCredentials || "That username or email and password do not match an account here." : e.code === "PASSWORD_SIGN_IN_OFF" ? passwordRefusalText(i, e.message) : e.message;
          errEl.style.display = "block";
          releaseBtn("aimeat-go-btn", signInLabel);
        }
      });
      document.getElementById("aimeat-reg-btn").addEventListener("click", async () => {
        const username = (
          /** @type {any} */
          document.getElementById("aimeat-reg-username").value.trim().toLowerCase()
        );
        const password = (
          /** @type {any} */
          document.getElementById("aimeat-reg-password").value
        );
        const emailEl = (
          /** @type {any} */
          document.getElementById("aimeat-reg-email")
        );
        const email = emailEl ? emailEl.value.trim() : "";
        const displayName = (
          /** @type {any} */
          document.getElementById("aimeat-reg-displayname").value.trim() || username
        );
        const errEl = document.getElementById("aimeat-reg-error");
        const createLabel = i.createAccountBtn || "Create account";
        errEl.style.display = "none";
        if (!username || username.length < 3) {
          errEl.textContent = i.errUserShort || "Username must be at least 3 characters";
          errEl.style.display = "block";
          return;
        }
        if (!OWNER_NAME_RE.test(username)) {
          errEl.textContent = i.errUserInvalid || "A username is 3 to 64 characters: letters a to z, digits and hyphens, starting and ending with a letter or digit.";
          errEl.style.display = "block";
          return;
        }
        const withEmail = !!emailEl && (EMAIL_REQUIRED || !!email);
        if (withEmail && !EMAIL_RE.test(email)) {
          errEl.textContent = i.errEmailInvalid || "Please enter a valid email address.";
          errEl.style.display = "block";
          return;
        }
        if (!password || password.length < 8) {
          errEl.textContent = i.errPassShort || "Password must be at least 8 characters";
          errEl.style.display = "block";
          return;
        }
        const btn = (
          /** @type {any} */
          document.getElementById("aimeat-reg-btn")
        );
        btn.textContent = i.working || "Working...";
        btn.disabled = true;
        if (withEmail) {
          releaseBtn("aimeat-reg-btn", createLabel);
          openEmailCompletion(username, password, false, "register", displayName, email, !EMAIL_REQUIRED);
          return;
        }
        try {
          await auth.register(username, displayName, { password, locale: currentModalLang() });
          finishLogin();
        } catch (e) {
          if (e.code === "EMAIL_REQUIRED") {
            releaseBtn("aimeat-reg-btn", createLabel);
            openEmailCompletion(username, password, false, "register", displayName);
            return;
          }
          if (twoStepAsked(e)) {
            releaseBtn("aimeat-reg-btn", createLabel);
            return;
          }
          errEl.textContent = e.message.includes("already registered") || e.message.includes("NAME_TAKEN") ? i.errNameTaken || "That username is taken. If it is yours, sign in instead." : e.message;
          errEl.style.display = "block";
          releaseBtn("aimeat-reg-btn", createLabel);
        }
      });
    }
  }

  // src/static/sdk-libs/auth/cluster.js
  function ensureClusterStyles() {
    if (document.getElementById("aimeat-cluster-css")) return;
    var st = document.createElement("style");
    st.id = "aimeat-cluster-css";
    st.textContent = [
      /* The cluster row. Inherits text colour from its host (gold pill or page header). */
      ".aimeat-ctl{display:inline-flex;align-items:center;gap:6px}",
      /* Segmented group: one bordered pill, every option a button. */
      ".aimeat-seg{display:inline-flex;align-items:stretch;height:26px;flex:0 0 auto;",
      "border:var(--shape-frame,2px) solid var(--shape-frame-colour,currentColor);border-radius:var(--aimeat-pill-radius,0);",
      "overflow:hidden;background:transparent}",
      ".aimeat-seg button{appearance:none;border:0;background:transparent;color:currentColor;",
      'opacity:.6;font:700 11px/1 "Inter","Segoe UI",system-ui,sans-serif;letter-spacing:.4px;',
      "padding:0 10px;margin:0;cursor:pointer;display:inline-flex;align-items:center;gap:4px;",
      "transition:opacity var(--motion-fast,120ms) ease,background var(--motion-fast,120ms) ease}",
      ".aimeat-seg button:hover{opacity:.9}",
      ".aimeat-seg button:focus-visible{outline:2px solid currentColor;outline-offset:-2px;opacity:1}",
      '.aimeat-seg button[aria-pressed="true"]{opacity:1;',
      "background:var(--aimeat-ink);color:var(--aimeat-paper)}",
      ".aimeat-seg button+button{border-left:0}",
      ".aimeat-seg .seg-ico{font-size:13px;line-height:1}",
      /* A control that has stood down. The group keeps its frame so it still reads as an
         instrument that exists, and the whole thing dims and takes the arrow cursor so nobody
         aims at it twice — the reason is on the group's title, because a native tooltip on a
         disabled button never appears. Used by a page that keeps its own palette (a genre body). */
      ".aimeat-seg--fixed{opacity:.55;cursor:default}",
      ".aimeat-seg button[disabled]{cursor:default;opacity:.6}",
      ".aimeat-seg button[disabled]:hover{opacity:.6}",
      /* Popover trigger (palette picker; language picker when 4+ languages). */
      ".aimeat-pop-wrap{position:relative;display:inline-flex;flex:0 0 auto}",
      ".aimeat-pop-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;",
      "gap:5px;height:26px;min-width:26px;padding:0 6px;background:transparent;",
      "border:var(--shape-frame,2px) solid var(--shape-frame-colour,currentColor);border-radius:var(--aimeat-pill-radius,0);",
      'cursor:pointer;color:currentColor;font:700 11px/1 "Inter","Segoe UI",system-ui,sans-serif;letter-spacing:.4px;',
      "transition:background var(--motion-fast,120ms) ease}",
      ".aimeat-pop-btn:hover{background:color-mix(in oklab,currentColor 12%,transparent)}",
      ".aimeat-pop-btn:focus-visible{outline:2px solid currentColor;outline-offset:-2px}",
      /* The popover panel: a real themed surface (not the host pill), so swatches read true. */
      ".aimeat-pop{position:absolute;top:calc(100% + 8px);right:0;z-index:1200;display:none;",
      "background:var(--color-base-200,#ffffff);color:var(--color-base-content,#1a1a2e);",
      "border:1px solid var(--color-base-300,#d9dbe1);border-radius:var(--radius-box,14px);",
      "box-shadow:var(--elev-pop,0 4px 10px rgb(15 18 25 / .1),0 18px 44px rgb(15 18 25 / .16));",
      "padding:8px;width:max-content;max-width:calc(100vw - 24px)}",
      ".aimeat-pop-wrap.aimeat-open .aimeat-pop{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px}",
      ".aimeat-pop.aimeat-pop-list{grid-template-columns:minmax(0,1fr)}",
      /* A group's name inside the popover (the node's themes above the theme's styles). */
      '.aimeat-pop-head{grid-column:1/-1;padding:6px 9px 2px;font:800 10px/1.2 "Inter","Segoe UI",system-ui,sans-serif;',
      "letter-spacing:calc(var(--shape-tracking-label,.1em) * .6);text-transform:var(--shape-case-label,uppercase);opacity:.7}",
      /* A sentence in the popover (why the light/dark switch is off): plain words, not a group name. */
      '.aimeat-pop-note{grid-column:1/-1;padding:4px 9px 6px;font:600 12px/1.35 "Inter","Segoe UI",system-ui,sans-serif}',
      ".aimeat-pop button{appearance:none;display:flex;align-items:center;gap:8px;padding:7px 9px;margin:0;",
      "background:transparent;border:1px solid transparent;border-radius:calc(var(--radius-box,14px) - 6px);",
      'cursor:pointer;color:inherit;font:600 12px/1.1 "Inter","Segoe UI",system-ui,sans-serif;text-align:left;',
      "transition:background var(--motion-fast,120ms) ease}",
      ".aimeat-pop button:hover{background:color-mix(in oklab,currentColor 8%,transparent)}",
      ".aimeat-pop button:focus-visible{outline:2px solid var(--color-primary,#e8564a);outline-offset:-2px}",
      '.aimeat-pop button[aria-pressed="true"]{border-color:var(--color-primary,#e8564a)}',
      /* Palette swatch chips: page/card/accent of the palette IN THE CURRENT MODE. The three
         colours are data (they vary per palette), so they arrive as inline background values on
         these spans — layout and everything else stays here. */
      ".aimeat-pal-chip{position:relative;flex:0 0 auto;width:26px;height:20px;border-radius:5px;",
      "border:1px solid color-mix(in oklab,currentColor 25%,transparent);overflow:hidden}",
      ".aimeat-pal-chip .pc-card{position:absolute;inset:5px 5px 3px 5px;border-radius:3px}",
      ".aimeat-pal-chip .pc-acc{position:absolute;right:3px;bottom:3px;width:7px;height:7px;border-radius:50%}",
      /* The trigger's icon: a painter's palette whose first blob is the active accent (palette.js). */
      ".aimeat-pal-ico{display:block;flex:0 0 auto}",
      /* A row across the whole popover: "Automatic: follows your device", above the looks. */
      ".aimeat-pop .aimeat-pop-wide{grid-column:1/-1}"
    ].join("");
    (document.head || document.documentElement).appendChild(st);
  }
  function clampPopover(pop) {
    pop.style.transform = "";
    var r = pop.getBoundingClientRect();
    var pad = 12;
    var shift = 0;
    if (r.left < pad) shift = pad - r.left;
    else if (r.right > window.innerWidth - pad) shift = window.innerWidth - pad - r.right;
    if (shift) pop.style.transform = "translateX(" + Math.round(shift) + "px)";
  }

  // src/static/sdk-libs/_core/format.js
  function fmt() {
    const ns2 = typeof window !== "undefined" ? window.AIMEAT : null;
    return ns2 && ns2.fmt ? ns2.fmt : null;
  }
  function person() {
    const ns2 = typeof window !== "undefined" ? window.AIMEAT : null;
    const auth2 = ns2 && ns2.auth;
    const p = auth2 && typeof auth2.displayPrefs === "function" ? auth2.displayPrefs() : null;
    return { region: p && p.region || null, timezone: p && p.timezone || null };
  }
  var refusedReported = "";
  function asPerson(call, opts, clock) {
    const p = person();
    const zone = clock && p.timezone && !(opts && opts.timeZone) ? p.timezone : null;
    if (!p.region && !zone) return call(void 0, opts);
    try {
      return call(p.region || void 0, zone ? Object.assign({}, opts, { timeZone: zone }) : opts);
    } catch (e) {
      const which = (p.region || "") + "|" + (zone || "");
      if (refusedReported !== which) {
        refusedReported = which;
        console.warn('[aimeat] This browser cannot write dates with the region "' + (p.region || "") + '" and the time zone "' + (zone || "") + `" of the person's settings; the browser's own format is used:`, e && /** @type {Error} */
        e.message);
      }
      return call(void 0, opts);
    }
  }
  function num(n, opts) {
    if (typeof n !== "number" || !Number.isFinite(n)) return String(n == null ? "" : n);
    const f = fmt();
    if (f && typeof f.num === "function") return f.num(n, opts);
    try {
      return asPerson((tag, o) => n.toLocaleString(tag, o), opts, false);
    } catch {
      return String(n);
    }
  }
  function money(n, currency, opts) {
    const f = fmt();
    if (f && typeof f.money === "function") return f.money(n, currency, opts);
    if (typeof n !== "number" || !Number.isFinite(n)) return String(n == null ? "" : n);
    const code = String(currency || "USD").toUpperCase();
    const digits = n !== 0 && Math.abs(n) < 0.01 ? 4 : 2;
    const o = Object.assign(
      { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits },
      opts
    );
    try {
      return asPerson((tag, oo) => n.toLocaleString(tag, oo), o, false);
    } catch {
      return num(n) + " " + code;
    }
  }

  // src/static/sdk-libs/auth/own-profile.js
  var kept = { key: null, answer: null };
  function keyOf(session) {
    return session && session.jwt ? String(session.jwt) + "|" + (session._app || "") : null;
  }
  function refusalOf(err) {
    return { ok: false, error: { code: err && err.code || "READ_FAILED", message: err && err.message || String(err) } };
  }
  function ownProfile(session, read) {
    var key = keyOf(session);
    var run = function() {
      var p;
      try {
        p = Promise.resolve(read());
      } catch (e) {
        p = Promise.reject(e);
      }
      return p.then(function(body) {
        return body;
      }, refusalOf);
    };
    if (!key) return run();
    if (kept.key !== key || !kept.answer) {
      var answer = run();
      kept.key = key;
      kept.answer = answer;
      answer.then(function(body) {
        if ((!body || !body.ok) && kept.answer === answer) kept.answer = null;
      });
    }
    return kept.answer;
  }
  function forgetOwnProfile() {
    kept.key = null;
    kept.answer = null;
  }

  // src/static/sdk-libs/auth/ai-state.js
  var cache = { key: null, data: null, pending: null, session: null, listeners: /* @__PURE__ */ new Set() };
  var DOMAINS = ["ai-usage", "ai-providers", "agents"];
  function keyOf2(session) {
    return session && session.jwt ? session.jwt + "|" + (session._app || "") : null;
  }
  var account = { key: null, email: null, confirmed: false };
  function readAccount(session) {
    if (!session || session._app || !session.jwt || session.federated) return;
    var key = keyOf2(session);
    if (account.key === key) return;
    account.key = key;
    account.email = null;
    account.confirmed = false;
    ownProfile(session, function() {
      return authApi("/v1/ghii/me", session.jwt);
    }).then(function(r) {
      if (account.key !== key) return;
      if (!r || !r.ok) {
        console.debug("[aimeat-auth] the account email was not read:", r && r.error);
        return;
      }
      var d = r.data || {};
      account.email = d.notification_email || "";
      account.confirmed = !!d.email_verified_at;
      cache.listeners.forEach(function(fn) {
        fn();
      });
    }).catch(function(err) {
      console.debug("[aimeat-auth] the account email was not read:", err);
    });
  }
  function customerNode() {
    return typeof window !== "undefined" && !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.linkFirst);
  }
  function tokenReadsAiState(session) {
    var p = parseJwt(session && session.jwt || "") || {};
    if (!Array.isArray(p.scopes)) return true;
    var roles = Array.isArray(p.roles) ? p.roles : [];
    if (roles.indexOf("owner") >= 0 && roles.indexOf("agent") < 0 && roles.indexOf("ecosystem") < 0) return true;
    return p.scopes.indexOf("ai:use") >= 0 || p.scopes.indexOf("ai:*") >= 0 || p.scopes.indexOf("*") >= 0;
  }
  function fetchState(session) {
    var key = keyOf2(session);
    if (!tokenReadsAiState(session)) {
      cache.data = { unavailable: true, reason: "SCOPE_DENIED", refused: true };
      cache.pending = null;
      return Promise.resolve().then(function() {
        if (cache.key === key) cache.listeners.forEach(function(fn) {
          fn();
        });
      });
    }
    var path = "/v1/ai/capabilities" + (session._app ? "?app_id=" + encodeURIComponent(session._app) : "");
    cache.pending = authApi(path, session.jwt).then(function(r) {
      if (cache.key === key) cache.data = r.data || { unavailable: true, reason: "empty answer" };
    }).catch(function(err) {
      console.debug("[aimeat-auth] the AI state was not read:", err);
      if (cache.key === key) cache.data = { unavailable: true, reason: String(err && err.code || err), refused: !!(err && err.code) };
    }).then(function() {
      if (cache.key !== key) return;
      cache.pending = null;
      cache.listeners.forEach(function(fn) {
        fn();
      });
    });
    return cache.pending;
  }
  var invalidate = null;
  function listenOnce() {
    if (invalidate || typeof window === "undefined") return;
    invalidate = function(ev) {
      var d = ev && ev.detail && ev.detail.domains;
      if (d && typeof d.forEach === "function") {
        var mine = false;
        d.forEach(function(x) {
          if (x === "ghii") mine = true;
        });
        if (mine && cache.session) {
          account.key = null;
          forgetOwnProfile();
          readAccount(cache.session);
        }
      }
      if (d && typeof d.forEach === "function") {
        var ours = false;
        d.forEach(function(x) {
          if (DOMAINS.indexOf(x) >= 0) ours = true;
        });
        if (!ours) return;
      }
      if (cache.data && cache.data.unavailable && cache.data.refused) return;
      var s = cache.session;
      if (s && keyOf2(s) === cache.key && !cache.pending) fetchState(s);
    };
    window.addEventListener("aimeat-live-update", invalidate);
    window.addEventListener("aimeat-ai-used", invalidate);
  }
  function readAiState(session, onChange) {
    var key = keyOf2(session);
    if (!key) return null;
    if (onChange) cache.listeners.add(onChange);
    listenOnce();
    if (cache.key !== key) {
      cache.key = key;
      cache.data = null;
      cache.session = session;
      fetchState(session);
    }
    readAccount(session);
    return cache.data;
  }
  function forgetAiState() {
    cache.key = null;
    cache.data = null;
    cache.pending = null;
    cache.session = null;
    account.key = null;
    account.email = null;
    account.confirmed = false;
    forgetOwnProfile();
  }
  var BOLT = "M13 2 3 14h9l-1 8 10-12h-9l1-8z";
  var GLYPH = {
    picture: '<rect x="2" y="4" width="13" height="11"/><path d="M5 15l-2 6M12 15l2 6M22 2l-7.5 7.5"/><path d="M14.5 9.5c-1.6 0-2.8 1.1-3 3 1.9-.2 3-1.4 3-3z" fill="currentColor"/>',
    sound: '<rect x="3" y="2" width="6" height="11" rx="3"/><path d="M1 10a5 5 0 0 0 10 0M6 15v5M3.5 20h5"/><path d="M14 9h3l5-4v14l-5-4h-3zM25 9a4.5 4.5 0 0 1 0 6"/>'
  };
  var GLYPH_OF = { vision: "picture", image: "picture", transcription: "sound", speech: "sound" };
  var WORD_OF = { vision: "capVision", image: "capImage", transcription: "capTranscription", speech: "capSpeech" };
  function glyphSvg(cap, missing2) {
    var g = GLYPH_OF[cap];
    var w = g === "sound" ? 23 : 19;
    return '<svg class="aimeat-ai-need-ico" width="' + w + '" height="19" viewBox="0 0 ' + (g === "sound" ? 28 : 24) + ' 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + GLYPH[g] + (missing2 ? '<path d="M2 2l' + (g === "sound" ? 24 : 20) + ' 20" stroke-width="2.4"/>' : "") + "</svg>";
  }
  function boltSvg(size) {
    return '<svg class="aimeat-ai-bolt-ico" width="' + size + '" height="' + size + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + BOLT + '" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
  }
  function fill(s, vars) {
    return String(s).replace(/\{(\w+)\}/g, function(_, k) {
      return vars[k] != null ? vars[k] : "";
    });
  }
  function words(st, i) {
    var main = st && st.main || {};
    var power = st && st.power || { state: "none" };
    return {
      led: main.connected ? i.aiOn || "Your AI is connected" : i.aiOff || "No AI connected yet",
      bolt: power.state === "ok" ? i.powerOk || "AI power available" : power.state === "over" ? i.powerOver || "Today's limit is reached" : i.powerNone || "No AI power here"
    };
  }
  function popupHtml(st, i) {
    var main = st.main || {};
    var power = st.power || { state: "none" };
    var caps = st.capabilities || {};
    var w = words(st, i);
    var out = '<div class="aimeat-ai-pop" role="dialog" aria-label="' + escHtml(i.powerName || "AI power") + '">';
    var who = cache.session || {};
    var ghii = customerNode() ? "" : who.ghii || "";
    var email = who._app ? null : account.email;
    if (ghii || email != null) {
      if (ghii) out += '<p class="aimeat-ai-who">' + escHtml(ghii) + "</p>";
      if (email != null) {
        out += '<p class="aimeat-ai-sub">' + escHtml(email ? fill(i.whoEmail || "Email: {email}", { email }) + (account.confirmed ? "" : " · " + (i.whoUnconfirmed || "not confirmed")) : i.whoNoEmail || "Email: none yet") + "</p>";
      }
      out += '<hr class="aimeat-ai-rule">';
    }
    out += '<p class="aimeat-ai-line"><span class="aimeat-ai-led-mini' + (main.connected ? "" : " is-off") + '" aria-hidden="true"></span><strong>' + escHtml(w.led) + "</strong></p>";
    if (main.latest && main.latest.name) out += '<p class="aimeat-ai-sub">' + escHtml(fill(i.aiLatest || "Last active: {name}", { name: main.latest.name })) + "</p>";
    if (main.agents) out += '<p class="aimeat-ai-sub">' + escHtml(fill(i.aiAgents || "Agents: {n}", { n: main.agents })) + "</p>";
    if (main.chat && !main.agents) out += '<p class="aimeat-ai-sub">' + escHtml(i.aiChat || "The chat here is ready") + "</p>";
    if (main.agents != null) {
      out += main.connected ? '<a class="aimeat-ai-link" href="' + escHtml(NODE_URL + "/v1/home?agents=1") + '">' + escHtml(i.aiShow || "Show connections") + "</a>" : '<a class="aimeat-ai-link" href="' + escHtml(NODE_URL + "/v1/profile?tab=mcp") + '">' + escHtml(i.aiConnect || "Connect your AI") + "</a>";
    }
    out += '<hr class="aimeat-ai-rule"><p class="aimeat-ai-line"><span class="aimeat-ai-bolt is-' + escHtml(power.state) + '">' + boltSvg(18) + "</span><strong>" + escHtml(power.state === "ok" ? i.powerOk || "AI power available" : power.state === "over" ? i.powerOver || "Today's limit is reached" : i.powerNone || "No AI power here") + "</strong></p>";
    if (power.state === "ok" && power.remainingUsd != null) {
      out += '<p class="aimeat-ai-text">' + escHtml(power.payer === "node" ? fill(i.powerLeftNode || "{left} of your allowance left.", { left: money(power.remainingUsd, "USD") }) : fill(i.powerLeft || "{left} left today. Daily limit {limit}.", { left: money(power.remainingUsd, "USD"), limit: money(power.limitUsd, "USD") })) + (power.low ? " <strong>" + escHtml(i.powerLow || "Running low.") + "</strong>" : "") + "</p>";
    }
    if (power.payer) {
      out += '<p class="aimeat-ai-sub">' + escHtml(power.payer === "node" ? i.payerNode || "This server pays." : power.payer === "agent" ? i.payerAgent || "The agent's own key pays." : i.payerOwn || "You pay with your own key.") + "</p>";
    }
    if (power.state !== "ok" && power.fix) out += '<p class="aimeat-ai-text">' + escHtml(power.fix) + "</p>";
    if (power.state !== "ok" && main.agents) out += '<p class="aimeat-ai-sub">' + escHtml(i.aiOwnStill || "Your connected AI still works on its own subscription.") + "</p>";
    var rows = function(list) {
      return list.map(function(r) {
        return "<li><span>" + escHtml(i[WORD_OF[r.cap]] || r.cap) + '</span><strong class="' + (r.on ? "is-on" : "is-off") + '">' + escHtml(r.on ? i.capOn || "On" : i.capOff || "Off") + "</strong></li>";
      }).join("");
    };
    if (Array.isArray(st.needs) && st.needs.length) {
      out += '<p class="aimeat-ai-head">' + escHtml(i.needHead || "This app uses") + '</p><ul class="aimeat-ai-list">' + rows(st.needs.map(function(n) {
        return { cap: n.capability, on: !!n.on };
      })) + "</ul>";
      var missing2 = st.needs.filter(function(n) {
        return !n.on;
      });
      var said = missing2.map(function(n) {
        return n.fix;
      }).filter(Boolean);
      said.filter(function(s, k) {
        return said.indexOf(s) === k;
      }).forEach(function(s) {
        out += '<p class="aimeat-ai-text">' + escHtml(s) + "</p>";
      });
      if (missing2.some(function(n) {
        return !n.fix;
      })) out += '<p class="aimeat-ai-text">' + escHtml(i.needRole || "Connect this app's AI roles in your AI settings.") + "</p>";
    } else if (power.state === "ok") {
      out += '<p class="aimeat-ai-head">' + escHtml(i.canHead || "What you can do now") + '</p><ul class="aimeat-ai-list">' + rows(["vision", "image", "transcription", "speech"].map(function(c) {
        return { cap: c, on: !!(caps[c] && caps[c].on) };
      })) + "</ul>";
    }
    var settings = power.settingsUrl || (st.needs || []).map(function(n) {
      return n.settingsUrl;
    }).filter(Boolean)[0] || NODE_URL + "/v1/profile?tab=ai";
    if (/^https?:\/\//.test(settings) || settings.charAt(0) === "/") {
      out += '<a class="aimeat-ai-link" href="' + escHtml(settings) + '">' + escHtml(i.aiSettings || "AI settings") + "</a>";
    }
    return out + "</div>";
  }
  function aiStatusHtml(st, i, place) {
    var w = words(st, i);
    if (st && st.unavailable) return "";
    if (place === "led") {
      var cls = !st ? "" : st.main && st.main.connected ? " is-on" : " is-off";
      return '<button type="button" class="aimeat-auth-dot aimeat-ai-led' + cls + '" data-ai-open' + (st ? ' aria-label="' + escHtml(w.led) + '" title="' + escHtml(w.led) + '"' : ' aria-hidden="true" tabindex="-1"') + "></button>";
    }
    if (!st || !st.power) return "";
    var needs = Array.isArray(st.needs) ? st.needs : [];
    return '<span class="aimeat-ai"><button type="button" class="aimeat-ai-bolt is-' + escHtml(st.power.state) + '" data-ai-open aria-haspopup="dialog" aria-expanded="false" aria-label="' + escHtml(w.bolt) + '" title="' + escHtml(w.bolt) + '">' + boltSvg(17) + "</button>" + needs.map(function(n) {
      var label = (i[WORD_OF[n.capability]] || n.capability) + ": " + (n.on ? i.capOn || "On" : i.capOff || "Off");
      return '<span class="aimeat-ai-need ' + (n.on ? "is-on" : "is-off") + '" role="img" aria-label="' + escHtml(label) + '" title="' + escHtml(label) + '">' + glyphSvg(n.capability, !n.on) + "</span>";
    }).join("") + popupHtml(st, i) + "</span>";
  }
  function aiCompactHtml(st) {
    if (!st || !st.power) return "";
    return '<span class="aimeat-ai-bolt is-' + escHtml(st.power.state) + '" aria-hidden="true">' + boltSvg(14) + "</span>";
  }
  function aiDotClass(st) {
    return !st || st.unavailable ? "" : st.main && st.main.connected ? " is-on" : " is-off";
  }
  function wireAiState(container) {
    var group = (
      /** @type {HTMLElement|null} */
      container.querySelector(".aimeat-ai")
    );
    if (!group) return;
    var bolt = group.querySelector(".aimeat-ai-bolt");
    var pop = (
      /** @type {HTMLElement|null} */
      group.querySelector(".aimeat-ai-pop")
    );
    container.querySelectorAll("[data-ai-open]").forEach(function(b) {
      b.addEventListener("click", function(ev) {
        ev.stopPropagation();
        var open = group.classList.toggle("aimeat-open");
        if (bolt) bolt.setAttribute("aria-expanded", open ? "true" : "false");
        if (open && pop) clampPopover(pop);
      });
    });
    group.addEventListener("mouseenter", function() {
      if (pop) clampPopover(pop);
    });
  }
  function ensureAiStateStyles() {
    if (document.getElementById("aimeat-ai-state-css")) return;
    var st = document.createElement("style");
    st.id = "aimeat-ai-state-css";
    st.textContent = aiStateCss("var(--aimeat-ink)", "var(--aimeat-paper)", "var(--shape-frame,2px) solid ");
    (document.head || document.documentElement).appendChild(st);
  }
  function aiStateCss(ink3, paper2, frame) {
    var on2 = "var(--aimeat-pill-ok,var(--success-fg,#047857))";
    var off2 = "var(--aimeat-pill-bad,var(--danger-fg,#C8322A))";
    return [
      ".aimeat-ai-led{appearance:none;border:0;padding:0;margin:0;cursor:pointer}",
      /* Before the answer arrives the light says nothing: neither green nor off. */
      ".aimeat-ai-led:not(.is-on):not(.is-off){background:color-mix(in oklab," + ink3 + " 18%,transparent);cursor:default}",
      ".aimeat-ai-led.is-off,.aimeat-auth-compact .cdot.is-off{background:color-mix(in oklab," + ink3 + " 38%,transparent)}",
      ".aimeat-ai-led:focus-visible,.aimeat-ai-bolt:focus-visible{outline:2px solid " + ink3 + ";outline-offset:2px}",
      ".aimeat-ai{position:relative;display:inline-flex;align-items:center;gap:6px}",
      ".aimeat-ai-bolt{appearance:none;display:inline-flex;align-items:center;justify-content:center;background:none;border:0;",
      "padding:2px;margin:0;color:" + ink3 + ";cursor:pointer;line-height:0}",
      ".aimeat-ai-bolt.is-ok path{fill:var(--aimeat-pill-power,var(--sun,#FFB52E))}",
      ".aimeat-ai-bolt.is-over path{fill:var(--aimeat-pill-over,var(--danger,#E0453A))}",
      ".aimeat-ai-bolt.is-none{opacity:.5}.aimeat-ai-bolt.is-none path{fill:none}",
      ".aimeat-ai-need{display:inline-flex;line-height:0}.aimeat-ai-need.is-on{color:" + on2 + "}.aimeat-ai-need.is-off{color:" + off2 + "}",
      ".aimeat-ai-pop{position:absolute;top:100%;right:0;z-index:1100;display:none;box-sizing:border-box;width:280px;",
      "max-width:calc(100vw - 24px);margin-top:8px;padding:12px 14px;text-align:left;white-space:normal;",
      "background:" + paper2 + ";color:" + ink3 + ";border:" + frame + ink3 + ";",
      "box-shadow:0 8px 24px rgb(15 18 25 / .16);font-size:13px;line-height:1.45;font-weight:400}",
      /* The hover bridge: the gap above the popup belongs to it, so the pointer can move in. */
      '.aimeat-ai-pop::before{content:"";position:absolute;left:0;right:0;top:-10px;height:10px}',
      ".aimeat-ai.aimeat-open .aimeat-ai-pop{display:block}",
      "@media (hover:hover){.aimeat-ai:hover .aimeat-ai-pop{display:block}}",
      ".aimeat-ai-pop p{margin:0 0 6px}",
      ".aimeat-ai-line{display:flex;align-items:center;gap:8px;font-size:14px}",
      ".aimeat-ai-line .aimeat-ai-bolt{padding:0;cursor:default}",
      ".aimeat-ai-led-mini{display:inline-block;width:10px;height:10px;flex:0 0 auto;background:var(--aimeat-pill-live,var(--success,#10B981))}",
      ".aimeat-ai-led-mini.is-off{background:color-mix(in oklab," + ink3 + " 38%,transparent)}",
      ".aimeat-ai-sub{opacity:.78;font-size:12.5px}",
      /* The identity in the typewriter face, as the pages print it; a long one breaks rather than overflows. */
      ".aimeat-ai-who{font-family:var(--font-mono,ui-monospace,monospace);font-size:12.5px;font-weight:700;overflow-wrap:anywhere}",
      ".aimeat-ai-pop .aimeat-ai-sub{overflow-wrap:anywhere}",
      ".aimeat-ai-rule{border:0;border-top:1px solid color-mix(in oklab," + ink3 + " 18%,transparent);margin:10px 0}",
      ".aimeat-ai-head{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;opacity:.75;margin-top:10px!important}",
      ".aimeat-ai-list{list-style:none;margin:0 0 8px;padding:0}",
      ".aimeat-ai-list li{display:flex;justify-content:space-between;gap:12px;padding:2px 0}",
      ".aimeat-ai-list .is-on{color:" + on2 + "}.aimeat-ai-list .is-off{color:" + off2 + "}",
      /* Specific enough to win over a host header's own link rules (the SPA's `.topnav-right a`). */
      ".aimeat-ai-pop a.aimeat-ai-link{display:inline-block;margin:2px 0 4px;padding:0;background:none;font-size:13px;font-weight:800;",
      "color:" + ink3 + ";text-decoration:underline;text-underline-offset:3px}",
      ".aimeat-ai-pop a.aimeat-ai-link:hover{color:var(--aimeat-pill-name,var(--accent,#E8564A))}",
      ".aimeat-auth-compact .aimeat-ai-bolt{padding:0}",
      /* In the compact popover (a phone) the detail is part of the panel: shown, not hovered. */
      "@media (max-width:600px){",
      ".aimeat-auth-wrap>.aimeat-auth-pill .aimeat-ai{flex:1 1 100%;flex-wrap:wrap}",
      ".aimeat-auth-wrap>.aimeat-auth-pill .aimeat-ai-pop{position:static;display:block;width:100%;margin:8px 0 0;box-shadow:none;border-width:1px}",
      ".aimeat-auth-wrap>.aimeat-auth-pill .aimeat-ai-pop::before{display:none}",
      "}"
    ].join("");
  }

  // src/static/sdk-libs/auth/locale.js
  function aimeatReadLang(locales) {
    return readLang(locales);
  }
  function aimeatApplyLang(lang) {
    writeLang(lang);
    try {
      document.documentElement.setAttribute("lang", lang);
    } catch {
    }
    try {
      window.dispatchEvent(new CustomEvent("aimeat-lang-change", { detail: { lang } }));
    } catch {
    }
  }
  function aimeatRestoreLang(opts) {
    var locales = readLocales(opts);
    if (!locales.length) return;
    try {
      document.documentElement.setAttribute("lang", aimeatReadLang(locales));
    } catch {
    }
  }
  function langName(code) {
    try {
      var dn = new Intl.DisplayNames([code], { type: "language" });
      var n = dn.of(code);
      if (n && n !== code) return n.charAt(0).toUpperCase() + n.slice(1);
    } catch {
    }
    return code.toUpperCase();
  }
  var SEGMENT_MAX = 3;
  function langSwitchHtml(i, locales) {
    if (!locales.length) return "";
    var cur = aimeatReadLang(locales);
    var group = i && i.switchLanguage ? i.switchLanguage : "Language";
    if (locales.length <= SEGMENT_MAX) {
      return '<span id="aimeat-lang-switch" class="aimeat-seg" role="group" aria-label="' + escHtml(group) + '">' + locales.map(function(c) {
        return '<button type="button" data-lang="' + escHtml(c) + '" aria-pressed="' + (c === cur) + '" title="' + escHtml(langName(c)) + '" aria-label="' + escHtml(langName(c)) + '">' + escHtml(c.toUpperCase()) + "</button>";
      }).join("") + "</span>";
    }
    return '<span id="aimeat-lang-switch" class="aimeat-pop-wrap"><button type="button" class="aimeat-pop-btn" aria-haspopup="listbox" aria-expanded="false" title="' + escHtml(group) + '" aria-label="' + escHtml(group) + '">' + escHtml(cur.toUpperCase()) + ' <span aria-hidden="true">▾</span></button><span class="aimeat-pop aimeat-pop-list" role="listbox">' + locales.map(function(c) {
      return '<button type="button" role="option" data-lang="' + escHtml(c) + '" aria-pressed="' + (c === cur) + '">' + escHtml(c.toUpperCase()) + " · " + escHtml(langName(c)) + "</button>";
    }).join("") + "</span></span>";
  }
  function wireLangSwitch(container, i, locales) {
    var root = container.querySelector("#aimeat-lang-switch");
    if (!root || !locales.length) return;
    var trigger = root.querySelector(".aimeat-pop-btn");
    function sync(cur) {
      root.querySelectorAll("button[data-lang]").forEach(function(b) {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-lang") === cur));
      });
      if (trigger) trigger.childNodes[0].textContent = cur.toUpperCase() + " ";
    }
    root.querySelectorAll("button[data-lang]").forEach(function(b) {
      b.addEventListener("click", function() {
        aimeatApplyLang(b.getAttribute("data-lang"));
        sync(b.getAttribute("data-lang"));
        root.classList.remove("aimeat-open");
        if (trigger) trigger.setAttribute("aria-expanded", "false");
      });
    });
    if (trigger) trigger.addEventListener("click", function(ev) {
      ev.stopPropagation();
      var open = root.classList.toggle("aimeat-open");
      trigger.setAttribute("aria-expanded", String(open));
      if (open) clampPopover(root.querySelector(".aimeat-pop"));
    });
    window.addEventListener("aimeat-lang-change", function(ev) {
      var e = (
        /** @type {CustomEvent} */
        ev
      );
      var lang = e && e.detail && e.detail.lang;
      if (lang && locales.indexOf(lang) >= 0) sync(lang);
    });
  }

  // src/static/sdk-libs/auth/pill-strings.js
  var PILL_STRINGS = {
    en: {
      loggedIn: "logged in",
      logoutBtn: "Log out",
      signInBtn: "❤️ Sign In",
      account: "Account",
      consentBtn: "❤️ Allow new permission",
      federated: "Federated",
      manageAccess: "Manage permissions",
      lightMode: "Light mode",
      darkMode: "Dark mode",
      themeLabel: "Light or dark",
      autoMode: "Automatic: follows your device",
      autoShort: "Auto",
      fixedRegister: "This register keeps its own light",
      styleLightOnly: "This style has a light mode only",
      styleDarkOnly: "This style has a dark mode only",
      lookThemes: "Themes",
      lookStyles: "Styles in this theme",
      modeOnly: "only",
      chooseLook: "Choose look",
      switchLanguage: "Language",
      pageSettings: "Settings",
      homeSettings: "Home settings",
      toDark: "Switch to dark",
      toLight: "Switch to light",
      aiOn: "Your AI is connected",
      aiOff: "No AI connected yet",
      aiAgents: "Agents: {n}",
      aiLatest: "Last active: {name}",
      aiChat: "The chat here is ready",
      aiConnect: "Connect your AI",
      aiShow: "Show connections",
      aiOwnStill: "Your connected AI still works on its own subscription.",
      powerName: "AI power",
      powerOk: "AI power available",
      powerOver: "Today's limit is reached",
      powerNone: "No AI power here",
      powerLeft: "{left} left today. Daily limit {limit}.",
      powerLeftNode: "{left} of your allowance left.",
      powerLow: "Running low.",
      payerOwn: "You pay with your own key.",
      payerNode: "This server pays.",
      payerAgent: "The agent's own key pays.",
      canHead: "What you can do now",
      needHead: "This app uses",
      capVision: "Read pictures",
      capImage: "Make pictures",
      capTranscription: "Speech to text",
      capSpeech: "Text to speech",
      capOn: "On",
      capOff: "Off",
      aiSettings: "AI settings",
      needRole: "Connect this app's AI roles in your AI settings.",
      whoEmail: "Email: {email}",
      whoUnconfirmed: "not confirmed",
      whoNoEmail: "Email: none yet"
    },
    fi: {
      loggedIn: "kirjautuneena",
      logoutBtn: "Kirjaudu ulos",
      signInBtn: "❤️ Kirjaudu",
      account: "Tili",
      consentBtn: "❤️ Hyväksy uusi oikeus",
      federated: "Federoitu",
      manageAccess: "Hallitse oikeuksia",
      lightMode: "Vaalea tila",
      darkMode: "Tumma tila",
      themeLabel: "Vaalea vai tumma",
      autoMode: "Automaattinen: seuraa laitteesi asetusta",
      autoShort: "Auto",
      fixedRegister: "Tämä rekisteri pitää oman valonsa",
      styleLightOnly: "Tällä tyylillä on vain vaalea tila",
      styleDarkOnly: "Tällä tyylillä on vain tumma tila",
      lookThemes: "Teemat",
      lookStyles: "Tämän teeman tyylit",
      modeOnly: "vain",
      chooseLook: "Valitse tyyli",
      switchLanguage: "Kieli",
      pageSettings: "Asetukset",
      homeSettings: "Kodin asetukset",
      toDark: "Vaihda tummaan",
      toLight: "Vaihda vaaleaan",
      aiOn: "Tekoälysi on yhdistetty",
      aiOff: "Tekoälyä ei ole vielä yhdistetty",
      aiAgents: "Agentteja: {n}",
      aiLatest: "Viimeksi käytössä: {name}",
      aiChat: "Tämän palvelimen chat on valmis",
      aiConnect: "Yhdistä tekoäly",
      aiShow: "Näytä yhteydet",
      aiOwnStill: "Yhdistetty tekoälysi toimii silti omalla tilauksellaan.",
      powerName: "Tekoälyvirta",
      powerOk: "Tekoälyvirtaa on",
      powerOver: "Päivän raja on täynnä",
      powerNone: "Tekoälyvirtaa ei ole",
      powerLeft: "{left} jäljellä tänään. Päivän raja on {limit}.",
      powerLeftNode: "Osuuttasi on jäljellä {left}.",
      powerLow: "Virta on vähissä.",
      payerOwn: "Maksat omalla avaimellasi.",
      payerNode: "Tämä palvelin maksaa.",
      payerAgent: "Agentin oma avain maksaa.",
      canHead: "Mitä voit tehdä nyt",
      needHead: "Tämä sovellus käyttää",
      capVision: "Kuvan tulkinta",
      capImage: "Kuvien teko",
      capTranscription: "Kuuntelu (puhe tekstiksi)",
      capSpeech: "Puhe (teksti ääneksi)",
      capOn: "Käytössä",
      capOff: "Ei käytössä",
      aiSettings: "Tekoälyn asetukset",
      needRole: "Yhdistä tämän sovelluksen tekoälyroolit tekoälyn asetuksissa.",
      whoEmail: "Sähköposti: {email}",
      whoUnconfirmed: "ei vahvistettu",
      whoNoEmail: "Sähköposti: ei vielä"
    },
    es: {
      loggedIn: "sesión iniciada",
      logoutBtn: "Cerrar sesión",
      signInBtn: "❤️ Entrar",
      account: "Cuenta",
      consentBtn: "❤️ Aceptar permiso nuevo",
      federated: "Federado",
      manageAccess: "Gestionar permisos",
      lightMode: "Modo claro",
      darkMode: "Modo oscuro",
      themeLabel: "Claro u oscuro",
      autoMode: "Automático: sigue el ajuste de tu dispositivo",
      autoShort: "Auto",
      fixedRegister: "Este registro conserva su propia luz",
      styleLightOnly: "Este estilo solo tiene modo claro",
      styleDarkOnly: "Este estilo solo tiene modo oscuro",
      lookThemes: "Temas",
      lookStyles: "Estilos de este tema",
      modeOnly: "solo",
      chooseLook: "Elige el aspecto",
      switchLanguage: "Idioma",
      pageSettings: "Ajustes",
      homeSettings: "Configuración del hogar",
      toDark: "Cambiar a oscuro",
      toLight: "Cambiar a claro",
      aiOn: "Tu IA está conectada",
      aiOff: "Aún no hay ninguna IA conectada",
      aiAgents: "Agentes: {n}",
      aiLatest: "Activa por última vez: {name}",
      aiChat: "El chat de este servidor está listo",
      aiConnect: "Conecta tu IA",
      aiShow: "Ver conexiones",
      aiOwnStill: "Tu IA conectada sigue funcionando con su propia suscripción.",
      powerName: "Energía de IA",
      powerOk: "Hay energía de IA",
      powerOver: "Se alcanzó el límite de hoy",
      powerNone: "No hay energía de IA aquí",
      powerLeft: "Quedan {left} hoy. Límite diario: {limit}.",
      powerLeftNode: "Te quedan {left} de tu asignación.",
      powerLow: "Queda poca.",
      payerOwn: "Pagas con tu propia clave.",
      payerNode: "Paga este servidor.",
      payerAgent: "Paga la clave propia del agente.",
      canHead: "Qué puedes hacer ahora",
      needHead: "Esta aplicación usa",
      capVision: "Leer imágenes",
      capImage: "Crear imágenes",
      capTranscription: "Escuchar (voz a texto)",
      capSpeech: "Hablar (texto a voz)",
      capOn: "Activo",
      capOff: "Inactivo",
      aiSettings: "Ajustes de IA",
      needRole: "Conecta los roles de IA de esta aplicación en tus ajustes de IA.",
      whoEmail: "Correo: {email}",
      whoUnconfirmed: "sin confirmar",
      whoNoEmail: "Correo: aún ninguno"
    }
  };
  function pillStrings(lang) {
    var base = PILL_STRINGS.en;
    var over = PILL_STRINGS[lang] || {};
    var out = {};
    for (var k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = over[k] || base[k];
    return out;
  }

  // src/static/sdk-libs/auth/palette.js
  function lookName(x) {
    return x && x.names && x.names[currentModalLang()] || x && x.name || "";
  }
  var AIMEAT_PALETTE_KEY = "aimeat-palette";
  var PALETTES = [
    { id: "aimeat", label: "AIMEAT", swatch: {
      light: { bg: "#eaeef7", card: "#ffffff", accent: "#e8564a" },
      dark: { bg: "#14151a", card: "#21232e", accent: "#ff6f62" }
    } },
    { id: "paper", label: "Paper", swatch: {
      light: { bg: "#eae2cf", card: "#fdfaf1", accent: "#a03040" },
      dark: { bg: "#151110", card: "#282017", accent: "#e08590" }
    } },
    { id: "circuit", label: "Circuit", swatch: {
      light: { bg: "#e9edf1", card: "#ffffff", accent: "#0e7290" },
      dark: { bg: "#0a0f14", card: "#18202b", accent: "#4fd2f2" }
    } },
    { id: "contrast", label: "Contrast", swatch: {
      light: { bg: "#e9e9e9", card: "#ffffff", accent: "#1d4ed8" },
      dark: { bg: "#000000", card: "#17171c", accent: "#99c2ff" }
    } },
    { id: "mist", label: "Mist", swatch: {
      light: { bg: "#e6eae4", card: "#fbfcfa", accent: "#47695a" },
      dark: { bg: "#141715", card: "#252b27", accent: "#9cc0ae" }
    } },
    { id: "voltage", label: "Voltage", swatch: {
      light: { bg: "#f1e4d2", card: "#ffffff", accent: "#c2187e" },
      dark: { bg: "#150d20", card: "#2c1d3f", accent: "#ff4fa8" }
    } }
  ];
  var HOUSE = "aimeat";
  function look() {
    try {
      var L = (
        /** @type {any} */
        window.__aimeatLook
      );
      return L && typeof L.state === "function" ? L : null;
    } catch {
      return null;
    }
  }
  function innerState() {
    var L = look();
    var s = L ? L.state() : null;
    return s && s.inner ? s : null;
  }
  function currentTheme(s) {
    for (var i = 0; i < s.themes.length; i++) if (s.themes[i].id === s.theme) return s.themes[i];
    return s.themes[0] || null;
  }
  function paletteRegistry() {
    var s = innerState();
    var th = s ? currentTheme(s) : null;
    if (!th) return PALETTES;
    return th.styles.map(function(x) {
      return { id: x.id, label: lookName(x), swatch: x.swatch };
    });
  }
  function aimeatReadPalette() {
    var L = look();
    if (L) return L.state().style || HOUSE;
    var ids = PALETTES.map(function(p) {
      return p.id;
    });
    try {
      var u = new URLSearchParams(location.search).get("palette");
      if (u && ids.indexOf(u) >= 0) return u;
    } catch {
    }
    try {
      var s = localStorage.getItem(AIMEAT_PALETTE_KEY);
      if (s && ids.indexOf(s) >= 0) return s;
    } catch {
    }
    var attr = document.documentElement.getAttribute("data-palette");
    return attr && ids.indexOf(attr) >= 0 ? attr : PALETTES[0].id;
  }
  function aimeatApplyPalette(id) {
    var L = look();
    if (L) {
      L.choose(null, id);
      return;
    }
    if (id === HOUSE) document.documentElement.removeAttribute("data-palette");
    else document.documentElement.setAttribute("data-palette", id);
    try {
      localStorage.setItem(AIMEAT_PALETTE_KEY, id);
    } catch {
    }
    try {
      window.dispatchEvent(new CustomEvent("aimeat-palette-change", { detail: { palette: id } }));
    } catch {
    }
  }
  function aimeatRestorePalette() {
    var L = look();
    if (!L) {
      var cur = aimeatReadPalette();
      if (cur !== HOUSE) document.documentElement.setAttribute("data-palette", cur);
      else document.documentElement.removeAttribute("data-palette");
    }
    try {
      window.addEventListener("storage", function(e) {
        if (e.key !== AIMEAT_PALETTE_KEY && e.key !== "aimeat-look-theme") return;
        var LL = look();
        if (LL) LL.apply(location.pathname);
        else if (e.key === AIMEAT_PALETTE_KEY && e.newValue) aimeatApplyPalette(e.newValue);
      });
    } catch {
    }
  }
  function chipHtml(sw) {
    return '<span class="aimeat-pal-chip" style="background:' + esc(sw.bg) + '"><span class="pc-card" style="background:' + esc(sw.card) + '"></span><span class="pc-acc" style="background:' + esc(sw.accent) + '"></span></span>';
  }
  var reopen = null;
  function paletteIconHtml(accent2) {
    return '<svg class="aimeat-pal-ico" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.7 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.7 1.7-1.7h2c3 0 5.5-2.5 5.5-5.5C22 6 17.5 2 12 2z"/><circle class="aimeat-pal-cur" cx="7.5" cy="10.5" r="1.8" stroke="none" fill="' + esc(accent2) + '"/><circle cx="10.5" cy="6.5" r="1.8" stroke="none" fill="#FFB52E"/><circle cx="15.5" cy="6.5" r="1.8" stroke="none" fill="#10B981"/><circle cx="18" cy="10.5" r="1.8" stroke="none" fill="#3B82F6"/></svg>';
  }
  function paletteControlHtml(i, autoRow) {
    var s = innerState();
    if (s && !s.personalChoice) return "";
    var list = paletteRegistry();
    var cur = aimeatReadPalette();
    var mode = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    var curAcc = (list.find(function(p) {
      return p.id === cur;
    }) || list[0]).swatch[mode].accent;
    var label = i && i.chooseLook || "Choose look";
    var themes = s && s.themes.length > 1 ? s.themes : null;
    var head = function(text) {
      return '<span class="aimeat-pop-head">' + esc(text) + "</span>";
    };
    return '<span id="aimeat-palette-switch" class="aimeat-pop-wrap"><button type="button" class="aimeat-pop-btn" aria-haspopup="listbox" aria-expanded="false" title="' + esc(label) + '" aria-label="' + esc(label) + '">' + paletteIconHtml(curAcc) + '</button><span class="aimeat-pop" role="listbox" aria-label="' + esc(label) + '">' + (autoRow || "") + (s && s.only ? '<span class="aimeat-pop-note">' + esc(s.only === "light" ? i && i.styleLightOnly || "This style has a light mode only" : i && i.styleDarkOnly || "This style has a dark mode only") + "</span>" : "") + (themes ? head(i && i.lookThemes || "Themes") + themes.map(function(t) {
      var def = t.styles.find(function(x) {
        return x.id === t.defaultStyle;
      }) || t.styles[0];
      return '<button type="button" role="option" data-look-theme="' + esc(t.id) + '" aria-label="' + esc(lookName(t)) + '" aria-pressed="' + (t.id === s.theme) + '" aria-selected="' + (t.id === s.theme) + '">' + (def ? chipHtml(def.swatch[mode]) : "") + esc(lookName(t)) + "</button>";
    }).join("") + head(i && i.lookStyles || "Styles in this theme") : "") + list.map(function(p) {
      return '<button type="button" role="option" data-palette="' + esc(p.id) + '" aria-label="' + esc(p.label) + '" aria-pressed="' + (p.id === cur) + '" aria-selected="' + (p.id === cur) + '">' + chipHtml(p.swatch[mode]) + esc(p.label) + "</button>";
    }).join("") + "</span></span>";
  }
  function wirePaletteControl(container, clampPopover2) {
    var root = container.querySelector("#aimeat-palette-switch");
    if (!root) return;
    var trigger = (
      /** @type {HTMLElement} */
      root.querySelector(".aimeat-pop-btn")
    );
    var list = paletteRegistry();
    function open() {
      root.classList.add("aimeat-open");
      trigger.setAttribute("aria-expanded", "true");
      clampPopover2(
        /** @type {HTMLElement} */
        root.querySelector(".aimeat-pop")
      );
    }
    function syncDot() {
      var cur = aimeatReadPalette();
      var mode = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
      var p = list.find(function(x) {
        return x.id === cur;
      }) || list[0];
      var dot = root.querySelector(".aimeat-pal-cur");
      if (dot) dot.setAttribute("fill", p.swatch[mode].accent);
      root.querySelectorAll("button[data-palette]").forEach(function(b) {
        b.setAttribute("aria-pressed", String(b.getAttribute("data-palette") === cur));
        b.setAttribute("aria-selected", String(b.getAttribute("data-palette") === cur));
        var pp = list.find(function(x) {
          return x.id === b.getAttribute("data-palette");
        });
        if (!pp) return;
        var s = pp.swatch[mode];
        var chip = (
          /** @type {HTMLElement|null} */
          b.querySelector(".aimeat-pal-chip")
        );
        var card = (
          /** @type {HTMLElement|null} */
          b.querySelector(".pc-card")
        );
        var acc = (
          /** @type {HTMLElement|null} */
          b.querySelector(".pc-acc")
        );
        if (chip) chip.style.background = s.bg;
        if (card) card.style.background = s.card;
        if (acc) acc.style.background = s.accent;
      });
    }
    root.querySelectorAll("button[data-palette]").forEach(function(b) {
      b.addEventListener("click", function() {
        aimeatApplyPalette(b.getAttribute("data-palette") || HOUSE);
        syncDot();
        root.classList.remove("aimeat-open");
        trigger.setAttribute("aria-expanded", "false");
      });
    });
    root.querySelectorAll("button[data-look-theme]").forEach(function(b) {
      b.addEventListener("click", function() {
        var L = look();
        if (!L) return;
        reopen = { compact: !!container.querySelector(".aimeat-auth-wrap.aimeat-open") };
        L.choose(b.getAttribute("data-look-theme"), null);
      });
    });
    trigger.addEventListener("click", function(ev) {
      ev.stopPropagation();
      if (root.classList.contains("aimeat-open")) {
        root.classList.remove("aimeat-open");
        trigger.setAttribute("aria-expanded", "false");
      } else open();
    });
    if (reopen) {
      var again = reopen;
      reopen = null;
      setTimeout(function() {
        var wrap = container.querySelector(".aimeat-auth-wrap");
        if (again.compact && wrap) {
          wrap.classList.add("aimeat-open");
          var cb = wrap.querySelector(".aimeat-auth-compact");
          if (cb) cb.setAttribute("aria-expanded", "true");
        }
        if (root.isConnected) open();
      }, 0);
    }
    window.addEventListener("aimeat-palette-change", syncDot);
    window.addEventListener("aimeat-theme-change", syncDot);
  }
  function esc(s) {
    return escapeHtml(s);
  }

  // src/static/sdk-libs/auth/pill.js
  var SETTINGS_ICON = '<svg class="cico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12"/><path d="M5 2.5v3M11 6.5v3M7 10.5v3"/></svg>';
  var LOGOUT_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/></svg>';
  function autoRowHtml(i) {
    if (aimeatFixedLight()) return "";
    var w = i.autoMode || "Automatic: follows your device";
    return '<button type="button" class="aimeat-pop-wide" data-mode-auto aria-pressed="' + aimeatAutoChosen() + '">' + escHtml(w) + "</button>";
  }
  function mountPill2(auth2, selector, opts = {}) {
    let container;
    if (selector && typeof selector === "object" && selector.nodeType === 1) {
      container = selector;
    } else if (selector && typeof selector === "object") {
      opts = selector;
      container = document.getElementById("aimeat-auth-bar");
      if (!container) {
        container = document.createElement("div");
        container.id = "aimeat-auth-bar";
        document.body.appendChild(container);
      }
    } else {
      container = document.querySelector(selector);
      if (!container) {
        console.error("AIMEAT: mountLoginButton container not found for selector:", selector, "— pass a CSS selector string, a DOM element, or an options object.");
        return;
      }
    }
    const locales = readLocales(opts);
    if (locales.length) aimeatRestoreLang({ locales });
    const labelLangs = locales.length ? locales : MODAL_LANGS;
    let i = Object.assign({}, pillStrings(aimeatReadLang(labelLangs)), opts.i18n);
    const useCompact = opts.compact !== void 0 ? !!opts.compact : true;
    function wireCompactTrigger() {
      var compactBtn = document.getElementById("aimeat-auth-compact");
      if (compactBtn) compactBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        var w = container.querySelector(".aimeat-auth-wrap");
        if (!w) return;
        var open = w.classList.toggle("aimeat-open");
        compactBtn.setAttribute("aria-expanded", open ? "true" : "false");
        var pop = (
          /** @type {HTMLElement|null} */
          w.querySelector(":scope > .aimeat-ctl, :scope > .aimeat-auth-pill")
        );
        if (open && pop) clampPopover(pop);
      });
    }
    function redrawIfMounted() {
      if (container.isConnected) render();
    }
    function render() {
      i = Object.assign({}, pillStrings(aimeatReadLang(labelLangs)), opts.i18n);
      const stored = auth2.getSession() || load("session");
      if (stored) {
        var live = auth2.getSession();
        var ai = live ? readAiState(live, redrawIfMounted) : null;
        var nameText = escHtml(stored.displayName || stored.ghii || stored.owner);
        var pillHtml = '<div class="aimeat-auth-pill">' + aiStatusHtml(ai, i, "led") + (opts.nameHref ? '<a class="aimeat-auth-ghii" href="' + escHtml(opts.nameHref) + '" title="' + escHtml(i.homeSettings || "Home settings") + '">' + nameText + "</a>" : '<span class="aimeat-auth-ghii">' + nameText + "</span>") + (stored.federated ? '<span class="aimeat-auth-fed">🌐 ' + escHtml(i.federated || "Federated") + "</span>" : "") + aiStatusHtml(ai, i, "bolt") + (stored._appOrigin && stored._app && !stored._own ? '<button id="aimeat-grant-gear" class="aimeat-auth-gear" title="' + escHtml(i.manageAccess || "Manage permissions") + '" aria-label="' + escHtml(i.manageAccess || "Manage permissions") + '">⚙️</button>' : "") + '<span class="aimeat-ctl">' + langSwitchHtml(i, locales) + modeSwitchHtml(i) + paletteControlHtml(i, autoRowHtml(i)) + '</span><button type="button" id="aimeat-logout-btn" class="aimeat-icon-btn aimeat-auth-logout" aria-label="' + escHtml(i.logoutBtn || "Log out") + '" title="' + escHtml(i.logoutBtn || "Log out") + '">' + LOGOUT_ICON + "</button></div>";
        ensureAuthPillStyles();
        ensureAiStateStyles();
        if (useCompact) {
          var ini = pillInitials(stored.displayName || stored.ghii || stored.owner);
          container.innerHTML = '<div class="aimeat-auth-wrap"><button class="aimeat-auth-compact" id="aimeat-auth-compact" aria-haspopup="true" aria-expanded="false" aria-label="' + escHtml(i.account || "Account") + '"><span class="cdot' + aiDotClass(ai) + '" aria-hidden="true"></span><span class="cini">' + escHtml(ini) + "</span>" + aiCompactHtml(ai) + '<span class="ccar" aria-hidden="true">▾</span></button>' + pillHtml + "</div>";
        } else {
          container.innerHTML = pillHtml;
        }
        document.getElementById("aimeat-logout-btn").addEventListener("click", () => {
          auth2.logout();
        });
        var gearBtn = document.getElementById("aimeat-grant-gear");
        if (gearBtn) gearBtn.addEventListener("click", () => {
          auth2.manageGrant().then(() => {
            render();
          }).catch(() => {
          });
        });
        wireAiState(container);
        wireCompactTrigger();
      } else {
        ensureAuthPillStyles();
        var clusterHtml = '<span class="aimeat-ctl">' + langSwitchHtml(i, locales) + modeSwitchHtml(i) + paletteControlHtml(i, autoRowHtml(i)) + "</span>";
        container.innerHTML = '<span class="aimeat-auth-out">' + (useCompact ? '<span class="aimeat-auth-wrap"><button class="aimeat-auth-compact" id="aimeat-auth-compact" aria-haspopup="true" aria-expanded="false" aria-label="' + escHtml(i.pageSettings || "Settings") + '" title="' + escHtml(i.pageSettings || "Settings") + '">' + SETTINGS_ICON + '<span class="ccar" aria-hidden="true">▾</span></button>' + clusterHtml + "</span>" : clusterHtml) + '<button id="aimeat-login-btn" class="aimeat-sign-btn">' + (typeof auth2.pendingConsent === "function" && auth2.pendingConsent() && i.consentBtn || opts.buttonText || i.signInBtn || "❤️ Sign In") + "</button></span>";
        document.getElementById("aimeat-login-btn").addEventListener("click", () => {
          var signInOpts = {};
          for (var k in opts) if (k !== "onLogin" && k !== "onSession") signInOpts[k] = opts[k];
          auth2.signIn(signInOpts).then((s) => {
            if (s) render();
          }).catch(() => {
          });
        });
        wireCompactTrigger();
      }
      wireModeSwitch(container, i);
      wireAutoMode(container);
      wireLangSwitch(container, i, locales);
      wirePaletteControl(container, clampPopover);
      guardInk(inkRoot(), container);
    }
    function inkRoot() {
      return container.querySelector(".aimeat-auth-pill, .aimeat-auth-out");
    }
    const holder = (
      /** @type {any} */
      container
    );
    if (typeof holder.__aimeatPillUnmount === "function") holder.__aimeatPillUnmount();
    ensureClusterStyles();
    render();
    window.addEventListener("aimeat-lang-change", render);
    window.addEventListener("aimeat-look-change", render);
    const stopInk = watchInk(inkRoot, container);
    document.addEventListener("click", (ev) => {
      container.querySelectorAll(".aimeat-pop-wrap.aimeat-open, .aimeat-ai.aimeat-open").forEach((w) => {
        if (!w.contains(
          /** @type {Node} */
          ev.target
        )) {
          w.classList.remove("aimeat-open");
          var b = w.querySelector(".aimeat-pop-btn, .aimeat-ai-bolt");
          if (b) b.setAttribute("aria-expanded", "false");
        }
      });
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      container.querySelectorAll(".aimeat-pop-wrap.aimeat-open, .aimeat-ai.aimeat-open").forEach((w) => {
        w.classList.remove("aimeat-open");
        var b = w.querySelector(".aimeat-pop-btn, .aimeat-ai-bolt");
        if (b) b.setAttribute("aria-expanded", "false");
      });
    });
    if (useCompact) {
      var closeCompact = () => {
        var w = container.querySelector(".aimeat-auth-wrap.aimeat-open");
        if (!w) return;
        w.classList.remove("aimeat-open");
        var cb = w.querySelector(".aimeat-auth-compact");
        if (cb) cb.setAttribute("aria-expanded", "false");
      };
      document.addEventListener("click", (ev) => {
        var w = container.querySelector(".aimeat-auth-wrap.aimeat-open");
        if (w && !w.contains(ev.target)) closeCompact();
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") closeCompact();
      });
    }
    const watcher = loginWatcher({ onLogin: opts.onLogin, onSession: opts.onSession }, auth2.getSession());
    const onLoginEvent = (session, meta) => {
      render();
      watcher.login(session, meta);
    };
    const onLogoutEvent = () => {
      watcher.logout();
      forgetAiState();
      render();
      if (opts.onLogout) opts.onLogout();
    };
    auth2.on("login", onLoginEvent);
    auth2.on("logout", onLogoutEvent);
    auth2.on("session-updated", render);
    auth2.on("consent-needed", redrawIfMounted);
    holder.__aimeatPillUnmount = () => {
      if (typeof auth2.off === "function") {
        auth2.off("login", onLoginEvent);
        auth2.off("logout", onLogoutEvent);
        auth2.off("session-updated", render);
        auth2.off("consent-needed", redrawIfMounted);
      }
      window.removeEventListener("aimeat-lang-change", render);
      window.removeEventListener("aimeat-look-change", render);
      stopInk();
    };
    if (isAppOrigin() && !auth2.getSession()) {
      const tryRestore = () => {
        if (navigator.onLine === false) {
          settleNoSession(tryRestore, true);
          return;
        }
        let settled = false;
        const probe = nodeUnreachable();
        probe.then((down) => {
          if (down && !settled && !auth2.getSession()) {
            settled = true;
            settleNoSession(tryRestore, true);
          }
        });
        restoreSessionFromAppOrigin(false).then((s) => {
          if (s || settled) return;
          settled = true;
          settleNoSession(tryRestore, probe);
        }).catch(() => {
        });
      };
      tryRestore();
    } else if (!auth2.getSession() && load("session")) {
      (typeof auth2._restore === "function" ? auth2._restore() : auth2.login()).catch(() => null).then((s) => {
        if (s) return;
        if (load("session")) {
          remove("session");
          emit("logout");
        } else render();
      });
    }
  }

  // src/static/sdk-libs/auth/auth.js
  provideSessionUi({ showLoginModal: showLoginModal2, mountPill: mountPill2 });

  // src/static/sdk-libs/auth/signup.js
  var USERNAME_RE = new RegExp("^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$");
  function fillTemplate(str, vars) {
    return String(str || "").replace(/\{(\w+)\}/g, function(_, k) {
      return vars[k] != null ? vars[k] : "";
    });
  }
  function cleanSignupParam() {
    try {
      var url = new URL(location.href);
      if (!url.searchParams.has("aimeat_signup")) return;
      url.searchParams.delete("aimeat_signup");
      history.replaceState(null, "", url.pathname + (url.search ? url.search : "") + url.hash);
    } catch {
    }
  }
  function showSignupNoticeModal(i, opts) {
    var old = document.getElementById("aimeat-modal");
    if (old) old.remove();
    var modal = document.createElement("div");
    modal.id = "aimeat-modal";
    document.body.appendChild(modal);
    modal.innerHTML = '<style>.aimeat-go{flex:1;padding:12px;background:linear-gradient(135deg,#E8564A,#D4493F);color:#fff;border:none;border-radius:10px;cursor:pointer;font-weight:700;font-size:15px;font-family:DM Sans,system-ui,sans-serif;box-shadow:0 2px 8px rgba(232,86,74,.25);transition:transform .15s,box-shadow .15s}.aimeat-cancel{padding:12px 20px;background:none;color:#1A1A2E;border:1px solid #E5E7EB;border-radius:10px;cursor:pointer;font-size:15px;font-weight:500;font-family:DM Sans,system-ui,sans-serif;transition:background .15s}.aimeat-cancel:hover{background:#F3F4F6}</style><div style="position:fixed;inset:0;background:rgba(26,26,46,.4);backdrop-filter:blur(8px);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;z-index:99999;font-family:DM Sans,system-ui,sans-serif;padding:24px"><div style="background:#FFFFFF;border-radius:16px;max-width:440px;width:100%;margin:auto;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.15),0 0 0 1px rgba(0,0,0,.05)"><div style="padding:28px 32px 24px"><h2 style="margin:0 0 8px;font-size:21px;font-weight:800;color:#1A1A2E">' + escHtml(opts.title || "") + '</h2><p style="margin:0 0 18px;font-size:14px;color:#6B7280;line-height:1.55">' + escHtml(opts.body || "") + '</p><div style="display:flex;gap:10px"><button id="aimeat-sn-primary" class="aimeat-go">' + escHtml(opts.primaryLabel || "OK") + "</button>" + (opts.showCancel ? '<button id="aimeat-sn-cancel" class="aimeat-cancel">' + escHtml(i.signupCancelBtn || "Cancel") + "</button>" : "") + "</div></div></div></div>";
    function close() {
      modal.remove();
      cleanSignupParam();
    }
    document.getElementById("aimeat-sn-primary").addEventListener("click", function() {
      close();
      if (opts.onPrimary) opts.onPrimary();
    });
    var cancelEl = document.getElementById("aimeat-sn-cancel");
    if (cancelEl) cancelEl.addEventListener("click", close);
  }
  function showGoogleSignupModal(pending2, i) {
    i = i || {};
    if (pending2 && pending2.mode === "link_existing") {
      var hint = pending2.existing_hint ? " " + fillTemplate(i.signupLinkHint || "(Username hint: {hint}.)", { hint: pending2.existing_hint }) : "";
      showSignupNoticeModal(i, {
        title: i.signupLinkTitle || "This email already has an account",
        body: fillTemplate(i.signupLinkIntro || "An AIMEAT account already uses {email}, but its email has not been verified yet. Sign in with your username and password once: that verifies your email, and after that this sign-in connects to your account automatically.", { email: pending2.email || "" }) + hint,
        primaryLabel: i.signupLinkSignInBtn || "Sign in with password",
        showCancel: true,
        onPrimary: function() {
          showLoginModal2({ i18n: i }, function() {
          });
        }
      });
      return;
    }
    var old = document.getElementById("aimeat-modal");
    if (old) old.remove();
    var modal = document.createElement("div");
    modal.id = "aimeat-modal";
    document.body.appendChild(modal);
    var emailNote = pending2.email ? '<p style="margin:0 0 14px;font-size:13px;color:#6B7280">' + escHtml(fillTemplate(i.signupEmailNote || "Signing up as {email}", { email: pending2.email })) + "</p>" : "";
    modal.innerHTML = '<style>.aimeat-inp{width:100%;padding:11px 14px;border:1.5px solid #E5E7EB;border-radius:10px;font-family:DM Sans,system-ui,sans-serif;font-size:15px;color:#1A1A2E;background:#FAFAF8;box-sizing:border-box;transition:all .15s;outline:none}.aimeat-inp:focus{border-color:#E8564A;box-shadow:0 0 0 3px rgba(232,86,74,.1)}.aimeat-go{flex:1;padding:12px;background:linear-gradient(135deg,#E8564A,#D4493F);color:#fff;border:none;border-radius:10px;cursor:pointer;font-weight:700;font-size:15px;font-family:DM Sans,system-ui,sans-serif;box-shadow:0 2px 8px rgba(232,86,74,.25);transition:transform .15s,box-shadow .15s}.aimeat-go:disabled{opacity:.55;cursor:not-allowed;box-shadow:none}.aimeat-label{display:block;margin-bottom:5px;font-size:12px;font-weight:600;letter-spacing:.5px;text-transform:uppercase;color:#6B7280}.aimeat-cancel{padding:12px 20px;background:none;color:#1A1A2E;border:1px solid #E5E7EB;border-radius:10px;cursor:pointer;font-size:15px;font-weight:500;font-family:DM Sans,system-ui,sans-serif;transition:background .15s}.aimeat-cancel:hover{background:#F3F4F6}</style><div style="position:fixed;inset:0;background:rgba(26,26,46,.4);backdrop-filter:blur(8px);display:flex;align-items:flex-start;justify-content:center;overflow-y:auto;z-index:99999;font-family:DM Sans,system-ui,sans-serif;padding:24px"><div style="background:#FFFFFF;border-radius:16px;max-width:440px;width:100%;margin:auto;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.15),0 0 0 1px rgba(0,0,0,.05)"><div style="padding:28px 32px 24px"><h2 style="margin:0 0 8px;font-size:21px;font-weight:800;color:#1A1A2E">' + escHtml(i.signupTitle || "Choose your username") + '</h2><p style="margin:0 0 6px;font-size:14px;color:#6B7280;line-height:1.5">' + escHtml(i.signupIntro || "You're signing in for the first time. Pick the username for your AIMEAT account.") + "</p>" + emailNote + '<label class="aimeat-label" for="aimeat-su-name">' + escHtml(i.signupUsernameLabel || "Username") + '</label><input id="aimeat-su-name" class="aimeat-inp" autocomplete="off" autocapitalize="none" spellcheck="false" value="' + escHtml(pending2.suggested || "") + '"><p id="aimeat-su-status" style="margin:6px 0 0;font-size:13px;min-height:18px"></p><p style="margin:8px 0 0;font-size:12px;color:#9CA3AF;line-height:1.45">' + escHtml(i.signupSuggestedHint || "We suggested one from your account. Change it to anything you like.") + '</p><div style="margin:16px 0 0;padding:12px 14px;background:#FFF7ED;border:1px solid #FED7AA;border-radius:10px;font-size:13px;color:#9A3412;line-height:1.5">' + escHtml(i.signupPermanentWarning || "This username is permanent. It identifies you across AIMEAT and cannot be changed later — the only way to change it is to delete your account and create a new one.") + '</div><label class="aimeat-label" for="aimeat-su-display" style="margin-top:16px">' + escHtml(i.signupDisplayNameLabel || "Display name") + '</label><input id="aimeat-su-display" class="aimeat-inp" autocomplete="off" maxlength="80" value="' + escHtml(pending2.displayName || "") + '"><p style="margin:6px 0 0;font-size:12px;color:#9CA3AF;line-height:1.45">' + escHtml(i.signupDisplayNameHint || "Shown to others. Not permanent, you can change it anytime later.") + '</p><div style="display:flex;gap:10px;margin-top:20px"><button id="aimeat-su-create" class="aimeat-go">' + escHtml(i.signupCreateBtn || "Create my account") + '</button><button id="aimeat-su-cancel" class="aimeat-cancel">' + escHtml(i.signupCancelBtn || "Cancel") + '</button></div><p id="aimeat-su-err" style="margin:10px 0 0;font-size:13px;color:#ef4444;display:none"></p></div></div></div>';
    var input = (
      /** @type {any} */
      document.getElementById("aimeat-su-name")
    );
    var statusEl = document.getElementById("aimeat-su-status");
    var createBtn = (
      /** @type {any} */
      document.getElementById("aimeat-su-create")
    );
    var cancelBtn = document.getElementById("aimeat-su-cancel");
    var errEl = document.getElementById("aimeat-su-err");
    var checkTimer = null;
    var lastChecked = "";
    function setStatus(text, color) {
      statusEl.textContent = text || "";
      statusEl.style.color = color || "#6B7280";
    }
    function evaluate() {
      errEl.style.display = "none";
      var name = (input.value || "").trim().toLowerCase();
      if (!USERNAME_RE.test(name)) {
        createBtn.disabled = true;
        setStatus(i.signupInvalid || "Username must be 3–64 characters: lowercase letters, numbers and hyphens.", "#ef4444");
        return;
      }
      createBtn.disabled = true;
      setStatus("…", "#9CA3AF");
      if (checkTimer) clearTimeout(checkTimer);
      checkTimer = setTimeout(function() {
        lastChecked = name;
        api("/v1/ghii/username-available?name=" + encodeURIComponent(name)).then(function(res) {
          var d = res && res.data;
          if (!d || (input.value || "").trim().toLowerCase() !== lastChecked) return;
          if (d.valid && d.available) {
            createBtn.disabled = false;
            setStatus(i.signupAvailable || "✓ Available", "#16a34a");
          } else if (!d.valid) {
            createBtn.disabled = true;
            setStatus(i.signupInvalid || d.reason || "Invalid username", "#ef4444");
          } else {
            createBtn.disabled = true;
            setStatus(i.signupTaken || "That username is already taken. Pick another.", "#ef4444");
          }
        }).catch(function() {
          createBtn.disabled = false;
          setStatus("", "#6B7280");
        });
      }, 350);
    }
    input.addEventListener("input", evaluate);
    input.addEventListener("keydown", function(e) {
      if (e.key === "Enter" && !createBtn.disabled) {
        e.preventDefault();
        createBtn.click();
      }
    });
    function close() {
      if (checkTimer) clearTimeout(checkTimer);
      modal.remove();
      cleanSignupParam();
      markSignupInProgress(false);
    }
    cancelBtn.addEventListener("click", close);
    createBtn.addEventListener("click", async function() {
      var name = (input.value || "").trim().toLowerCase();
      if (!USERNAME_RE.test(name)) {
        evaluate();
        return;
      }
      var displayEl = (
        /** @type {any} */
        document.getElementById("aimeat-su-display")
      );
      var displayName = displayEl ? (displayEl.value || "").trim() : "";
      createBtn.disabled = true;
      createBtn.textContent = i.signupCreating || "Creating account...";
      errEl.style.display = "none";
      try {
        var res = await api("/v1/ghii/login/" + (pending2.provider || "google").split(":").join("/") + "/finalize", {
          method: "POST",
          credentials: "include",
          body: JSON.stringify({ username: name, displayName })
        });
        cleanSignupParam();
        var redirect = res && res.data && res.data.redirect || pending2.redirect || "/";
        location.href = NODE_URL + redirect;
      } catch (e) {
        var msg = e && e.message ? e.message : "Could not create account";
        if (msg.indexOf("already registered") >= 0 || msg.indexOf("NAME_TAKEN") >= 0) msg = i.signupTaken || msg;
        errEl.textContent = msg;
        errEl.style.display = "block";
        createBtn.textContent = i.signupCreateBtn || "Create my account";
        evaluate();
      }
    });
    evaluate();
  }
  function maybeShowGoogleSignup() {
    var params;
    try {
      params = new URLSearchParams(location.search);
    } catch {
      return;
    }
    if (params.get("aimeat_signup") !== "1") return;
    markSignupInProgress(true);
    function showExpired() {
      markSignupInProgress(false);
      function open(i) {
        showSignupNoticeModal(i || {}, {
          title: i && i.signupExpiredTitle || "Sign-in session expired",
          body: i && i.signupExpiredBody || "Your sign-in session expired or was interrupted. No password is needed: just click “Continue with Google” again to restart.",
          primaryLabel: i && i.signupExpiredOkBtn || "OK",
          showCancel: false
        });
      }
      loadModalI18n(currentModalLang()).then(open).catch(function() {
        open({});
      });
    }
    api("/v1/ghii/login/pending", { credentials: "include" }).then(function(res) {
      var pending2 = res && res.data;
      if (!pending2) {
        showExpired();
        return;
      }
      loadModalI18n(currentModalLang()).then(function(i) {
        showGoogleSignupModal(pending2, i || {});
      }).catch(function() {
        showGoogleSignupModal(pending2, {});
      });
    }).catch(function() {
      showExpired();
    });
  }

  // src/static/sdk-libs/_core/namespace.js
  function namespace() {
    if (!window.AIMEAT) window.AIMEAT = {};
    if (typeof window.AIMEAT.escapeHtml !== "function") window.AIMEAT.escapeHtml = escapeHtml;
    return window.AIMEAT;
  }
  function attach(key, value) {
    const ns2 = namespace();
    ns2[key] = value;
    return ns2;
  }

  // src/static/sdk-libs/auth/display-prefs.js
  var KEEP_KEY = "display-prefs";
  function identityOf(s) {
    return s ? String(s.ghii || s.owner || s.identity || "") : "";
  }
  function makeDisplayPrefs(getSession, store) {
    var keep = store || { save, load, remove };
    var who = null;
    var region = null;
    var timezone = null;
    var asked = false;
    function announce() {
      try {
        window.dispatchEvent(new CustomEvent("aimeat-prefs-change", { detail: { region, timezone } }));
      } catch (e) {
        console.warn("[aimeat-auth] The display settings changed but the page could not be told:", e && /** @type {Error} */
        e.message);
      }
    }
    function read(s, forWho) {
      ownProfile(s, function() {
        return s.fetch("/v1/ghii/me");
      }).then(function(body) {
        if (who !== forWho) return;
        if (!body || !body.ok || !body.data) {
          if (body && body.error && body.error.code === "READ_FAILED") {
            console.warn("[aimeat-auth] Reading the display settings failed; dates follow the browser:", body.error.message);
          }
          return;
        }
        var r = body.data.region || null;
        var z = body.data.timezone || null;
        keep.save(KEEP_KEY, { who: forWho, region: r, timezone: z });
        if (r === region && z === timezone) return;
        region = r;
        timezone = z;
        announce();
      }, function(e) {
        console.warn("[aimeat-auth] Reading the display settings failed; dates follow the browser:", e && /** @type {Error} */
        e.message);
      });
    }
    function current() {
      var s;
      try {
        s = getSession();
      } catch (e) {
        console.warn("[aimeat-auth] The session could not be read; dates follow the browser:", e && /** @type {Error} */
        e.message);
        s = null;
      }
      var id = identityOf(s);
      if (!s || !id || s.federated) {
        who = null;
        region = null;
        timezone = null;
        asked = false;
        return { region: null, timezone: null };
      }
      if (id !== who) {
        who = id;
        asked = false;
        var kept2 = keep.load(KEEP_KEY);
        var mine = kept2 && kept2.who === id;
        region = mine ? kept2.region || null : null;
        timezone = mine ? kept2.timezone || null : null;
      }
      if (!asked) {
        asked = true;
        read(s, id);
      }
      return { region, timezone };
    }
    function forget() {
      who = null;
      region = null;
      timezone = null;
      asked = false;
      keep.remove(KEEP_KEY);
    }
    return { current, forget };
  }

  // src/static/sdk-libs/auth/index.js
  if (typeof document !== "undefined" && document.addEventListener) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", maybeShowGoogleSignup);
    else maybeShowGoogleSignup();
  }
  function maybeShowAuthError() {
    var code = readAuthError();
    if (code) showLoginModal2({ authError: code }, function() {
    });
    var step = readAuthStep();
    if (step === "second_factor") {
      loadModalI18n(currentModalLang()).then(function(i18n) {
        showLoginModal2({ i18n: i18n || {}, secondFactorLink: true }, function() {
        });
      });
    }
    var setupToken = step === "two_step_setup" ? readTwoStepToken() : null;
    if (setupToken) {
      loadModalI18n(currentModalLang()).then(function(i18n) {
        showLoginModal2({ i18n: i18n || {}, twoStepSetup: setupToken }, function() {
        });
      });
    }
    if (step === "key_credentials") showOwedKeyCredentials();
    var checkedLink = step === "login_link" ? readLoginLinkFragment() : null;
    if (checkedLink) {
      loadModalI18n(currentModalLang()).then(function(i18n) {
        showLoginModal2({ i18n: i18n || {}, loginLink: checkedLink }, function() {
        });
      });
    }
    var fedStart = step === "federated_start" ? readFederatedStart() : null;
    if (fedStart) {
      Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function(got) {
        var signedIn = (
          /** @type {any} */
          got[1]
        );
        if (!signedIn || !signedIn.jwt) keepPendingFederatedStart(fedStart);
        showLoginModal2({ i18n: got[0] || {}, federatedStart: fedStart }, function() {
        });
      });
    } else {
      resumeFederatedStart();
    }
    var fedBack = step === "federated_signin" ? readFederatedFragment() : null;
    if (fedBack) finishFederatedSignIn(fedBack);
  }
  function resumeFederatedStart() {
    var raw;
    try {
      raw = sessionStorage.getItem(FED_PENDING_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function(got) {
      var signedIn = (
        /** @type {any} */
        got[1]
      );
      if (!signedIn || !signedIn.jwt) return;
      var req = takePendingFederatedStart();
      if (req) showLoginModal2({ i18n: got[0] || {}, federatedStart: req }, function() {
      });
    });
  }
  function finishFederatedSignIn(fed) {
    api("/v1/ghii/login/federated", {
      method: "POST",
      credentials: "include",
      body: JSON.stringify({ attestation: fed.attestation, signature: fed.signature })
    }).then(function(data) {
      auth.adoptLoginAnswer(data);
      location.replace(fed.back || "/");
    }).catch(function(e) {
      loadModalI18n(currentModalLang()).then(function(i18n) {
        showLoginModal2({ i18n: i18n || {}, authError: e && e.code || "UNKNOWN" }, function() {
        });
      });
    });
  }
  function showOwedKeyCredentials() {
    Promise.all([loadModalI18n(currentModalLang()), auth._restore()]).then(function(got) {
      var session = (
        /** @type {any} */
        got[1]
      );
      if (!session || !session.jwt) return null;
      return authApi("/v1/ghii/key-credentials", session.jwt, { method: "POST", body: "{}" }).then(function(r) {
        showLoginModal2({ i18n: got[0] || {}, keyCredentials: {
          credentials: r.data.key_credentials,
          jwt: session.jwt,
          continueTo: r.data.continue_to || null
        } }, function() {
        });
      });
    }).catch(function(e) {
      console.warn("[aimeat-auth] The new sign-in details could not be shown:", e && e.message);
    });
  }
  if (typeof document !== "undefined" && document.addEventListener) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", maybeShowAuthError);
    else maybeShowAuthError();
  }
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") refreshOnFocus();
    });
  }
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("focus", refreshOnFocus);
  }
  auth.getLang = function(locales) {
    return aimeatReadLang(readLocales({ locales }));
  };
  auth.setLang = function(lang) {
    aimeatApplyLang(String(lang).toLowerCase());
  };
  auth.getPalette = function() {
    return aimeatReadPalette();
  };
  auth.setPalette = function(id) {
    aimeatApplyPalette(String(id).toLowerCase());
  };
  auth.getPalettes = function() {
    return paletteRegistry().map(function(p) {
      return { id: p.id, label: p.label, swatch: p.swatch };
    });
  };
  var displayPrefs = makeDisplayPrefs(function() {
    return auth.getSession();
  });
  auth.displayPrefs = displayPrefs.current;
  on("logout", displayPrefs.forget);
  if (typeof document !== "undefined") {
    aimeatRestorePalette();
    aimeatRestoreMode();
    aimeatRestoreLang();
  }
  if (typeof document !== "undefined" && document.readyState === "loading" && document.addEventListener) {
    document.addEventListener("DOMContentLoaded", function() {
      aimeatRestoreLang();
    });
  }
  var ns = attach("auth", auth);
  ns.version = "2026-12-14-001";
})();
