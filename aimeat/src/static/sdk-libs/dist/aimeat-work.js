// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/work/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-work.js (with a per-node config prelude).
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

  // src/static/sdk-libs/_core/session.js
  function getSession(libLabel) {
    const auth = window.AIMEAT && window.AIMEAT.auth;
    if (!auth) {
      throw new Error("AIMEAT.auth is required. Include aimeat-auth.js before " + (libLabel || "this library"));
    }
    const s = auth.getSession();
    if (!s) throw new Error("Not logged in. Call AIMEAT.auth.login() first.");
    return s;
  }
  function authFetch(path, opts, libLabel) {
    return getSession(libLabel).fetch(path, opts);
  }
  function makeSession(libLabel) {
    return {
      getSession: () => getSession(libLabel),
      authFetch: (path, opts) => authFetch(path, opts, libLabel)
    };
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

  // src/static/sdk-libs/_core/public-fetch.js
  var signedInOnly = false;
  var SHARED_FLAG = "__aimeatSignedInOnly";
  function knownSignedInOnly() {
    if (signedInOnly) return true;
    const w = typeof window !== "undefined" ? window : null;
    if (!w) return false;
    if (w[SHARED_FLAG] === true) return true;
    if (w.__AIMEAT_SDK_CFG__ && w.__AIMEAT_SDK_CFG__.signedInOnly === true) return true;
    const search = w.location && typeof w.location.search === "string" ? w.location.search : "";
    return /[?&]access=/.test(search);
  }
  function refusedWithoutSession() {
    const body = {
      ok: false,
      error: {
        code: "SIGN_IN_REQUIRED",
        message: "This server shows its content to its own signed-in accounts only. Sign in, or connect your AI to this server, and ask again."
      }
    };
    return new Response(JSON.stringify(body), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  function learnSignedInOnly() {
    signedInOnly = true;
    if (typeof window !== "undefined" && window) window[SHARED_FLAG] = true;
  }
  function sessionJwt() {
    const auth = typeof window !== "undefined" && window.AIMEAT && window.AIMEAT.auth;
    const s = auth && typeof auth.getSession === "function" ? auth.getSession() : null;
    return s && s.jwt || null;
  }
  var SESSION_WAIT_MS = 4e3;
  function sessionSoon(ms) {
    const now = sessionJwt();
    if (now) return Promise.resolve(now);
    const auth = typeof window !== "undefined" && window.AIMEAT && window.AIMEAT.auth;
    if (!auth || typeof auth.on !== "function") return Promise.resolve(null);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof auth.off === "function") auth.off("login", finish);
        resolve(sessionJwt());
      };
      const timer = setTimeout(finish, ms);
      auth.on("login", finish);
    });
  }
  function withSession(init, jwt) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + jwt);
    return { ...init, headers };
  }
  async function publicFetch(url, init = {}, opts = {}) {
    const known = knownSignedInOnly();
    const early = known ? opts.mayBeOpen ? sessionJwt() : await sessionSoon(SESSION_WAIT_MS) : null;
    if (known && !early && !opts.mayBeOpen) return refusedWithoutSession();
    const r = await fetch(url, early ? withSession(init, early) : init);
    if (r.status !== 401 || early) return r;
    if (!(r.headers.get("content-type") || "").includes("json")) return r;
    const body = await r.clone().json();
    if (!body || !body.error || body.error.code !== "SIGN_IN_REQUIRED") return r;
    learnSignedInOnly();
    const jwt = sessionJwt();
    return jwt ? fetch(url, withSession(init, jwt)) : r;
  }

  // src/static/sdk-libs/work/index.js
  var { authFetch: authFetch2 } = makeSession("aimeat-work.js");
  async function publicFetch2(path) {
    const r = await publicFetch(NODE_URL + path);
    return r.json();
  }
  var work = {
    // ── Catalogue (public, no auth) ──
    // Browse action catalogue
    async catalogue(opts) {
      const params = new URLSearchParams();
      if (opts?.search) params.set("search", opts.search);
      if (opts?.category) params.set("category", opts.category);
      if (opts?.page) params.set("page", String(opts.page));
      if (opts?.per_page) params.set("per_page", String(opts.per_page));
      const qs = params.toString();
      const res = await publicFetch2("/v1/catalogue" + (qs ? "?" + qs : ""));
      if (!res.ok) throw new Error(res.error?.message || "Failed to browse catalogue");
      return res.data;
    },
    // Get action details, or null for an action the catalogue does not have (the node answers
    // ACTION_NOT_FOUND; NOT_FOUND is kept for an older node).
    async getAction(actionId) {
      const res = await publicFetch2("/v1/catalogue/" + encodeURIComponent(actionId));
      if (!res.ok) {
        if (res.error?.code === "ACTION_NOT_FOUND" || res.error?.code === "NOT_FOUND") return null;
        throw new Error(res.error?.message || "Failed to get action");
      }
      return res.data;
    },
    // Browse agent directory
    async agents(opts) {
      const params = new URLSearchParams();
      if (opts?.page) params.set("page", String(opts.page));
      if (opts?.per_page) params.set("per_page", String(opts.per_page));
      const qs = params.toString();
      const res = await publicFetch2("/v1/catalogue/agents" + (qs ? "?" + qs : ""));
      if (!res.ok) throw new Error(res.error?.message || "Failed to list agents");
      return res.data;
    },
    // Get node stats
    async stats() {
      const res = await publicFetch2("/v1/stats");
      if (!res.ok) throw new Error(res.error?.message || "Failed to get stats");
      return res.data;
    },
    // Catalogue change detection hash
    async hash() {
      const res = await publicFetch2("/v1/catalogue/hash");
      if (!res.ok) throw new Error(res.error?.message || "Failed to get hash");
      return res.data;
    },
    // ── Work Requests (Tier 1, JWT auth) ──
    /**
     * Submit a work request.
     * @param {string} actionId The action's id, as the catalogue lists it.
     * @param {string} providerGaii The provider the catalogue lists for the action.
     * @param {Record<string, any>} input A JSON object with the fields the action reads, for example
     *   { text: '...' }. Text, a number, an array or null is refused with 400.
     * @param {{ ttl_hours?: number, priority?: 'low'|'normal'|'high', callback_url?: string }} [opts]
     */
    async request(actionId, providerGaii, input, opts) {
      const body = {
        action_id: actionId,
        provider_gaii: providerGaii,
        input,
        ...opts
      };
      const res = await authFetch2("/v1/work/request", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to submit work request");
      return res.data;
    },
    // Submit batch work requests
    async batch(requests) {
      const res = await authFetch2("/v1/work/batch", {
        method: "POST",
        body: JSON.stringify({ requests })
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to submit batch");
      return res.data;
    },
    // ── Provider Inbox ──
    // Get pending work items (provider perspective)
    async inbox() {
      const res = await authFetch2("/v1/work/inbox");
      if (!res.ok) throw new Error(res.error?.message || "Failed to get inbox");
      return res.data;
    },
    // ── Work Status & Actions ──
    // Get work status by tracking code
    async status(trackingCode) {
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode));
      if (!res.ok) throw new Error(res.error?.message || "Failed to get work status");
      return res.data;
    },
    // Accept work (provider)
    async accept(trackingCode) {
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode) + "/accept", {
        method: "POST"
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to accept work");
      return res.data;
    },
    // Mark work as in_progress (provider)
    async progress(trackingCode) {
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode) + "/progress", {
        method: "POST"
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to update progress");
      return res.data;
    },
    // Reject work (provider)
    async reject(trackingCode, reason) {
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode) + "/reject", {
        method: "POST",
        body: JSON.stringify({ reason })
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to reject work");
      return res.data;
    },
    /**
     * Deliver work output (provider).
     * @param {string} trackingCode The work item's tracking code.
     * @param {Record<string, any>} output A JSON object, for example { text: '...' }. Text, a number,
     *   an array or null is refused with 400.
     * @param {any} [metadata] Anything the provider adds about the delivery.
     */
    async deliver(trackingCode, output, metadata) {
      const body = (
        /** @type {Record<string, any>} */
        { output }
      );
      if (metadata) body.metadata = metadata;
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode) + "/deliver", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to deliver work");
      return res.data;
    },
    // Rate a delivery (requester)
    async rate(trackingCode, rating, comment) {
      const body = (
        /** @type {Record<string, any>} */
        { rating }
      );
      if (comment) body.comment = comment;
      const res = await authFetch2("/v1/work/" + encodeURIComponent(trackingCode) + "/rate", {
        method: "POST",
        body: JSON.stringify(body)
      });
      if (!res.ok) throw new Error(res.error?.message || "Failed to rate work");
      return res.data;
    },
    // ── Convenience: Poll for completion ──
    // Resolves at delivered or rated; throws at cancelled (the provider rejected it, or its peer node
    // left) and expired. 'rejected', 'failed' and 'completed' are no status the node sets; they stay
    // for an older node.
    async waitFor(trackingCode, opts) {
      const interval = opts?.interval || 2e3;
      const timeout = opts?.timeout || 6e4;
      const start = Date.now();
      while (Date.now() - start < timeout) {
        const data = await work.status(trackingCode);
        if (data.status === "delivered" || data.status === "rated" || data.status === "completed") {
          return data;
        }
        if (data.status === "cancelled" || data.status === "rejected" || data.status === "expired" || data.status === "failed") {
          throw new Error("Work " + data.status + ": " + (data.output || trackingCode));
        }
        await new Promise((r) => setTimeout(r, interval));
      }
      throw new Error("Work timed out after " + timeout + "ms");
    }
  };
  attach("work", work);
})();
