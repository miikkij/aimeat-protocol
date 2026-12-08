// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/app-space/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-app-space.js (with a per-node config prelude).
"use strict";
(() => {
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

  // src/static/sdk-libs/_core/app-ref.js
  function appRef() {
    try {
      const node = document.getElementById("aimeat-app-ref");
      if (!node) return null;
      const raw = node.textContent || "";
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = JSON.parse(raw.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
      }
      if (!parsed || !parsed.owner || !parsed.app_id) return null;
      const ref = { owner: String(parsed.owner), filename: String(parsed.app_id) };
      if (typeof parsed.stable_id === "string" && parsed.stable_id) ref.stableId = parsed.stable_id;
      if (parsed.tour_invite === false) ref.tourInvite = false;
      return ref;
    } catch {
      return null;
    }
  }

  // src/static/sdk-libs/_core/public-fetch.js
  var signedInOnly = false;
  function sessionJwt() {
    const auth = typeof window !== "undefined" && window.AIMEAT && window.AIMEAT.auth;
    const s = auth && typeof auth.getSession === "function" ? auth.getSession() : null;
    return s && s.jwt || null;
  }
  function withSession(init, jwt) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + jwt);
    return { ...init, headers };
  }
  async function publicFetch(url, init = {}) {
    const early = signedInOnly ? sessionJwt() : null;
    const r = await fetch(url, early ? withSession(init, early) : init);
    if (r.status !== 401 || early) return r;
    if (!(r.headers.get("content-type") || "").includes("json")) return r;
    const body = await r.clone().json();
    if (!body || !body.error || body.error.code !== "SIGN_IN_REQUIRED") return r;
    signedInOnly = true;
    const jwt = sessionJwt();
    return jwt ? fetch(url, withSession(init, jwt)) : r;
  }

  // src/static/sdk-libs/_core/escape.js
  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // src/static/sdk-libs/_core/namespace.js
  function namespace() {
    if (!window.AIMEAT) window.AIMEAT = {};
    if (typeof window.AIMEAT.escapeHtml !== "function") window.AIMEAT.escapeHtml = escapeHtml;
    return window.AIMEAT;
  }
  function attach(key, value) {
    const ns = namespace();
    ns[key] = value;
    return ns;
  }

  // src/static/sdk-libs/app-space/index.js
  function session() {
    const auth = window.AIMEAT && window.AIMEAT.auth;
    return auth && typeof auth.getSession === "function" ? auth.getSession() : null;
  }
  function appId() {
    const ref = appRef();
    if (!ref || !ref.stableId) {
      throw Object.assign(new Error("This page names no app id: AIMEAT.appSpace works in an app served by an AIMEAT node."), { code: "NO_APP_ID" });
    }
    return ref.stableId;
  }
  var path = (rest) => "/v1/apps/" + encodeURIComponent(appId()) + "/space" + rest;
  var filePath = (p) => String(p).split("/").map(encodeURIComponent).join("/");
  function fail(res, fallback) {
    throw Object.assign(
      new Error(res && res.error && res.error.message || fallback),
      { code: res && res.error ? res.error.code : void 0 }
    );
  }
  async function call(rest, opts) {
    const s = session();
    if (s) return s.fetch(path(rest), opts);
    const res = await publicFetch(NODE_URL + path(rest), opts || {});
    return res.json();
  }
  var appSpace = {
    /** The app's stable id (`app_<uuidv7>`), or null on a page the node did not serve. */
    id() {
      const ref = appRef();
      return ref && ref.stableId ? ref.stableId : null;
    },
    /** One key's value, or null when the space holds none. Throws on any other refusal. */
    async get(key) {
      const res = await call("/keys/" + encodeURIComponent(key));
      if (res && res.ok) return res.data.value;
      if (res && res.error && res.error.code === "NOT_FOUND") return null;
      return fail(res, "Failed to read the app space");
    },
    /**
     * Write one key. `opts.expectedVersion` writes only when the key is at that version (0: only when
     * it does not exist yet). Answers `{ version }`.
     */
    async set(key, value, opts) {
      const body = { value };
      if (opts && typeof opts.expectedVersion === "number") body.expected_version = opts.expectedVersion;
      const res = await call("/keys/" + encodeURIComponent(key), { method: "PUT", body: JSON.stringify(body) });
      if (!res || !res.ok) fail(res, "Failed to write the app space");
      return { version: res.data.version };
    },
    async remove(key) {
      const res = await call("/keys/" + encodeURIComponent(key), { method: "DELETE" });
      if (!res || !res.ok) fail(res, "Failed to delete from the app space");
      return true;
    },
    /** One page of keys (no values): `{ items: [{ key, size, version, updated_at }], next_cursor }`. */
    async list(opts) {
      const o = opts || {};
      const q = ["prefix", "limit", "cursor"].filter((k) => o[k] !== void 0 && o[k] !== null && o[k] !== "").map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
      const res = await call("/keys" + (q ? "?" + q : ""));
      if (!res || !res.ok) fail(res, "Failed to list the app space");
      return { items: res.data.items, next_cursor: res.data.next_cursor };
    },
    /** The address of one file, for an <img>, an <audio> or a fetch. A public part needs no sign-in. */
    fileUrl(p) {
      return NODE_URL + path("/files/" + filePath(p));
    },
    /**
     * Store one file (a File or a Blob). The node gives an address for the bytes, and they go there
     * in one PUT; the quota and the key check run when they land. Answers `{ path }`.
     */
    async upload(p, blob, opts) {
      const s = session();
      if (!s) throw Object.assign(new Error("Writing in the app space needs a sign-in."), { code: "AUTH_REQUIRED" });
      const type = opts && opts.mimeType || blob && blob.type || "application/octet-stream";
      const res = await s.fetch(path("/upload-url"), { method: "POST", body: JSON.stringify({ path: p, mime_type: type }) });
      if (!res || !res.ok) fail(res, "Failed to start the upload");
      const put = await fetch(res.data.upload_url, { method: "PUT", headers: { "Content-Type": type }, body: blob });
      if (!put.ok) {
        const body = /json/i.test(put.headers.get("content-type") || "") ? await put.json() : null;
        fail(body, "The upload was refused (" + put.status + ")");
      }
      return { path: p };
    },
    /** One page of files under `opts.folder`: `{ items: [{ path, size, mime_type, created_at }], next_cursor }`. */
    async files(opts) {
      const o = opts || {};
      const q = ["folder", "limit", "cursor"].filter((k) => o[k] !== void 0 && o[k] !== null && o[k] !== "").map((k) => k + "=" + encodeURIComponent(o[k])).join("&");
      const res = await call("/files" + (q ? "?" + q : ""));
      if (!res || !res.ok) fail(res, "Failed to list the app space files");
      return { items: res.data.items, next_cursor: res.data.next_cursor };
    },
    async removeFile(p) {
      const res = await call("/files/" + filePath(p), { method: "DELETE" });
      if (!res || !res.ok) fail(res, "Failed to delete the file");
      return true;
    },
    /** What the space holds and may hold, for the owner and the collaborators. */
    async usage() {
      const res = await call("/usage");
      if (!res || !res.ok) fail(res, "Failed to read the app space use");
      return res.data;
    }
  };
  attach("appSpace", appSpace);
  var index_default = appSpace;
})();
