// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/data/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-data.js (with a per-node config prelude).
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

  // src/static/sdk-libs/_core/purchases.js
  var PURCHASE_ID_RE = /^ap_[a-f0-9]{24}$/;
  var MAX_HELD = 20;
  var STORE_PREFIX = "aimeat.purchases.";
  function thisApp() {
    const ref = appRef();
    return ref ? String(ref.owner).split("@")[0] + "/" + ref.filename : null;
  }
  function stored(app) {
    try {
      const raw = window.localStorage.getItem(STORE_PREFIX + app);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter(function(id) {
        return typeof id === "string" && PURCHASE_ID_RE.test(id);
      }) : [];
    } catch (e) {
      console.warn("aimeat-commerce: the held purchases could not be read from this browser", e);
      return [];
    }
  }
  function store(app, ids) {
    try {
      window.localStorage.setItem(STORE_PREFIX + app, JSON.stringify(ids.slice(0, MAX_HELD)));
    } catch (e) {
      console.warn("aimeat-commerce: a purchase id could not be kept in this browser; keep the purchase link", e);
    }
  }
  function holdPurchase(app, id) {
    if (!app || !PURCHASE_ID_RE.test(id)) return;
    store(app, [id].concat(stored(app).filter(function(x) {
      return x !== id;
    })));
  }
  function heldPurchaseIds(app) {
    if (!app) return [];
    try {
      const carried = new URLSearchParams(window.location.search).get("aimeat_purchase");
      if (carried && PURCHASE_ID_RE.test(carried)) holdPurchase(app, carried);
    } catch (e) {
      console.warn("aimeat-commerce: the page address could not be read for a purchase link", e);
    }
    return stored(app);
  }
  function purchasesHeader(app) {
    const ids = heldPurchaseIds(app).slice(0, 5);
    return ids.length ? { "X-AIMEAT-Purchases": ids.join(",") } : {};
  }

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

  // src/static/sdk-libs/data/index.js
  var { authFetch: authFetch2 } = makeSession("aimeat-data.js");
  function withProvenance(res) {
    const prov = res.meta?.provenance;
    return prov ? { ...res.data, provenance: prov } : res.data;
  }
  function refusal(res, fallback, fallbackCode) {
    const e = res && res.error;
    const err = (
      /** @type {Error & { code: string, details?: unknown }} */
      new Error(e && e.message || fallback)
    );
    err.code = e && e.code || fallbackCode || "REQUEST_FAILED";
    if (e && e.details !== void 0) err.details = e.details;
    return err;
  }
  async function appConfigView() {
    const ref = appRef();
    if (!ref) return null;
    const r = await publicFetch((APEX_URL || "") + "/v1/apps/" + encodeURIComponent(ref.owner) + "/" + encodeURIComponent(ref.filename) + "/config");
    const body = await r.json();
    if (body && body.ok) return body.data || {};
    if (body && body.error && body.error.code === "NOT_FOUND") return null;
    throw refusal(body, "The app config could not be read (HTTP " + r.status + "). Try again.", "APP_CONFIG_UNREADABLE");
  }
  function fullIdentity(gaii) {
    const s = String(gaii == null ? "" : gaii);
    if (!s || s.indexOf("@") >= 0 || s.indexOf(":") >= 0 || !NODE_ID) return s;
    return s + "@" + NODE_ID;
  }
  function isCaller(identity) {
    const auth = typeof window !== "undefined" && window.AIMEAT && window.AIMEAT.auth;
    const s = auth && typeof auth.getSession === "function" ? auth.getSession() : null;
    if (!s || !s.owner) return false;
    const id = fullIdentity(identity);
    return id === fullIdentity(String(s.owner)) || !!s.ghii && id === String(s.ghii);
  }
  async function publicEntryResponse(gaii, key) {
    const url = NODE_URL + "/v1/memory/" + encodeURIComponent(fullIdentity(gaii)) + "/" + encodeURIComponent(key) + "?soft=1";
    const r = await publicFetch(url);
    const res = await r.json();
    if (!res.ok) {
      if (res.error?.code === "NOT_FOUND") return null;
      throw refusal(res, "Failed to read public memory");
    }
    return res;
  }
  function scopeParams(opts) {
    const p = new URLSearchParams();
    if (opts?.agent) p.set("agent", opts.agent);
    else if (opts?.ownerScope) p.set("owner_scope", "true");
    return p;
  }
  function withParams(path, params) {
    const qs = params.toString();
    if (!qs) return path;
    return path + (path.indexOf("?") >= 0 ? "&" : "?") + qs;
  }
  var DISCOVER_READS_AT_ONCE = 6;
  async function mapAtMost(items, n, fn) {
    const out = new Array(items.length);
    let next = 0;
    async function worker() {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(n, items.length); w++) workers.push(worker());
    await Promise.all(workers);
    return out;
  }
  function discoverRow(item, mine) {
    return {
      key: item.key,
      owner_gaii: item.owner_gaii,
      visibility: item.visibility,
      tags: item.tags,
      version: item.version,
      created_at: item.created_at,
      updated_at: item.updated_at,
      mine
    };
  }
  var data = {
    /**
     * Write or upsert a memory entry. `{ expectedVersion: n }` is the node's optimistic lock: the
     * write is refused (VERSION_CONFLICT) when the record is no longer at version n, so a page that
     * saves its whole copy cannot write over a change an AI or another tab made meanwhile.
     * @param {string} key
     * @param {any} value
     * @param {Record<string, any> & { expectedVersion?: number }} [opts]
     */
    async set(key, value, opts) {
      const { expectedVersion, ...rest } = opts || {};
      const body = { key, value, visibility: "private", ...rest };
      if (typeof expectedVersion === "number") body.expected_version = expectedVersion;
      const res = await authFetch2("/v1/memory", { method: "POST", body: JSON.stringify(body) });
      if (!res.ok) throw refusal(res, "Failed to set memory");
      return res.data;
    },
    /**
     * Read a single entry's value. Resolves null ONLY when the key does not exist; a read the node
     * refused (401, 403, 429, 5xx) throws an Error whose `code` is the node's (RATE_LIMITED,
     * ACCESS_DENIED, INTERNAL_ERROR, …). That is what makes "read, change, write the whole value" safe:
     * the write after a refused read never runs, so it cannot replace the stored record with a default.
     * Uses ?soft=1 so a missing key is a clean 200 (value null), with no 404 in the browser console.
     *
     * When the caller's own key is missing or empty, the app creator's public value of the same key is
     * read instead (the seed an app ships with). That fallback runs only after "does not exist", never
     * after a refusal, and only on an unscoped read. If the creator read itself fails it is logged and
     * get() resolves null, because the caller's own key is still absent.
     *
     * @param {string} key
     * @param {{ agent?: string, ownerScope?: boolean }} [opts] read from one of the owner's agents'
     *   namespaces, or across the owner's whole set (GHII + agents).
     */
    async get(key, opts) {
      const res = await authFetch2(withParams(
        "/v1/memory/" + encodeURIComponent(key) + "?soft=1",
        scopeParams(opts)
      ));
      if (!res.ok && res.error?.code !== "NOT_FOUND") throw refusal(res, 'The key "' + key + '" could not be read. Nothing was changed; try again.', "READ_FAILED");
      var val = res.ok ? res.data.value : null;
      var isEmpty = val == null || typeof val === "object" && Object.keys(val).length === 0;
      if (!isEmpty) return val;
      if (opts?.agent || opts?.ownerScope) return val;
      var creator = document.querySelector('meta[name="aimeat-creator"]')?.getAttribute("content");
      if (!creator) {
        var m = location.pathname.match(/\/v1\/apps\/([^/]+)\//);
        if (m) {
          creator = decodeURIComponent(m[1]);
          if (creator && !creator.includes("@")) creator = creator + "@" + NODE_ID;
        }
      }
      if (creator && !isCaller(creator)) {
        try {
          var pub = await data.getPublic(creator, key);
          if (pub != null) return pub;
        } catch (e) {
          console.warn('[aimeat-data] get("' + key + `"): the app creator's public value could not be read:`, e && /** @type {Error} */
          e.message);
        }
      }
      return val;
    },
    // Read full entry metadata. opts: { agent, ownerScope } as in get().
    // `provenance` is folded in from the envelope's `meta` — see withProvenance().
    async getEntry(key, opts) {
      const res = await authFetch2(withParams(
        "/v1/memory/" + encodeURIComponent(key),
        scopeParams(opts)
      ));
      if (!res.ok) {
        if (res.error?.code === "NOT_FOUND") return null;
        throw refusal(res, "Failed to get memory");
      }
      return withProvenance(res);
    },
    // Update with optimistic locking
    async update(key, value, version, opts) {
      const body = { value, version, ...opts };
      const res = await authFetch2("/v1/memory/" + encodeURIComponent(key), {
        method: "PUT",
        body: JSON.stringify(body)
      });
      if (!res.ok) throw refusal(res, "Failed to update memory");
      return res.data;
    },
    /**
     * Change some fields of a record and keep the rest (PATCH /v1/memory/:key, a JSON Merge Patch:
     * a field set to null is removed, an array is replaced whole). The node merges into the stored
     * value, so a field an AI wrote meanwhile stays. `{ ifVersion: n }` refuses the merge when the
     * record is no longer at version n; `{ ownerScope: true }` patches the owner's copy.
     * @param {string} key
     * @param {Record<string, any>} patch
     * @param {{ ifVersion?: number, ownerScope?: boolean, visibility?: string, tags?: string[] }} [opts]
     * @returns {Promise<any>}
     */
    async patch(key, patch, opts) {
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
        throw new Error("AIMEAT.data.patch(key, patch): patch must be an object of the fields to change.");
      }
      const o = opts || {};
      const body = { patch };
      if (typeof o.ifVersion === "number") body.if_version = o.ifVersion;
      if (o.ownerScope === true) body.owner_scope = true;
      if (o.visibility) body.visibility = o.visibility;
      if (Array.isArray(o.tags)) body.tags = o.tags;
      const res = await authFetch2("/v1/memory/" + encodeURIComponent(key), { method: "PATCH", body: JSON.stringify(body) });
      if (!res.ok) throw refusal(res, 'The key "' + key + '" could not be changed.');
      return res.data;
    },
    /**
     * Delete an entry.
     *
     * `{ ownerScope: true }` deletes the key wherever it sits in this owner's scope — including a
     * namespace one of their agents wrote it into. `list({ ownerScope: true })` already returns those
     * keys, so without the same opt-in here an app can show a record it cannot remove.
     *
     * @param {string} key
     * @param {{ ownerScope?: boolean }} [opts]
     */
    async delete(key, opts) {
      const res = await authFetch2(withParams(
        "/v1/memory/" + encodeURIComponent(key),
        scopeParams(opts)
      ), { method: "DELETE" });
      if (!res.ok) throw refusal(res, "Failed to delete memory");
      return res.data;
    },
    /**
     * List memory keys.
     *
     * opts:
     *   prefix, visibility, tags   — as before
     *   agent      — list ONE of the owner's agents' namespaces (full GAII `name#owner@node`)
     *   ownerScope — list across the owner's GHII + every same-owner agent. An owner session
     *                already gets this server-side; an app-grant token needs it stated.
     *   meta       — omit every `value` and report each entry's `bytes` instead. Use this for
     *                any listing you render as a table/board: the default response inlines
     *                every value, so a fleet-wide prefix can be megabytes per call.
     *   count      — return only `{ count }` (server-side COUNT, no values). A cheap
     *                "did anything change?" probe; its cache is dropped by any memory write.
     */
    async list(opts) {
      const params = scopeParams(opts);
      if (opts?.prefix) params.set("prefix", opts.prefix);
      if (opts?.visibility) params.set("visibility", opts.visibility);
      if (opts?.tags) params.set("tags", opts.tags.join(","));
      if (opts?.meta) params.set("include", "meta");
      if (opts?.count) params.set("count", "true");
      const qs = params.toString();
      const res = await authFetch2("/v1/memory" + (qs ? "?" + qs : ""));
      if (!res.ok) throw refusal(res, "Failed to list memory");
      return res.data;
    },
    /** Cheap change probe: the number of keys under a prefix, no values transferred. */
    async count(opts) {
      const d = await data.list({ ...opts || {}, count: true });
      return d && typeof d.count === "number" ? d.count : null;
    },
    /**
     * List OTHER people's public entries under a key prefix, with their values. The read for a shared
     * feed, a public leaderboard or a community map: each user writes their own public key, and this is
     * how everyone else finds them.
     *
     * search() and list() never do this. They read the caller's own identity set (the signed-in person
     * and their agents), so a feed built on them shows each visitor only their own posts, which looks
     * like "nobody has posted yet" and is invisible on a one-account test. This calls
     * GET /v1/memory/discover, which lists public entries across the node's users but carries no values
     * and leaves the caller out, and makes up both: one public read per row (at most six at a time) and
     * the caller's own public entries under the prefix, marked `mine: true`.
     *
     * It needs a signed-in session, because the listing route does: a signed-out visitor gets the usual
     * "Not logged in" error, so design that state rather than rendering it as an empty feed. A row whose
     * value is gone by the time it is read (deleted, or made private) is left out; if every read fails,
     * the first error is thrown instead of returning an empty list.
     *
     * @param {string} prefix  Key prefix, e.g. 'myapp.feed.'.
     * @param {{ limit?: number, offset?: number, owner?: string, withValues?: boolean, includeMine?: boolean }} [opts]
     *   limit       rows asked of the node, 1 to 200 (default 50); it pages with offset.
     *   owner       only entries whose owner GAII starts with this.
     *   withValues  false returns metadata only and makes no public reads (default true).
     *   includeMine false leaves the caller's own entries out, as the route does (default true).
     * @returns {Promise<Array<{ key: string, owner_gaii: string, value?: any, visibility: string,
     *   tags?: string[], version?: number, created_at?: string, updated_at?: string, mine: boolean }>>}
     *   The caller's own rows first, then everyone else's in the node's order.
     */
    async discover(prefix, opts) {
      const o = opts || {};
      const withValues = o.withValues !== false;
      const limit = Math.min(Math.max(parseInt(String(o.limit), 10) || 50, 1), 200);
      const params = new URLSearchParams();
      if (prefix) params.set("prefix", prefix);
      params.set("limit", String(limit));
      if (o.offset) params.set("offset", String(o.offset));
      if (o.owner) params.set("owner", o.owner);
      const res = await authFetch2("/v1/memory/discover?" + params.toString());
      if (!res.ok) throw refusal(res, "Failed to discover public memory");
      const found = (res.data?.items || []).filter(function(i) {
        return i && i.key && i.owner_gaii;
      });
      const rows = [];
      const seen = /* @__PURE__ */ new Set();
      if (o.includeMine !== false) {
        const own = new URLSearchParams();
        if (prefix) own.set("prefix", prefix);
        own.set("visibility", "public");
        own.set("limit", String(limit));
        if (!withValues) own.set("include", "meta");
        const mineRes = await authFetch2("/v1/memory?" + own.toString());
        if (!mineRes.ok) throw refusal(mineRes, "Failed to list your own public memory");
        (mineRes.data?.items || []).forEach(function(item) {
          const row = discoverRow(item, true);
          if (withValues) row.value = item.value;
          seen.add(row.owner_gaii + "\n" + row.key);
          rows.push(row);
        });
      }
      const theirs = found.filter(function(i) {
        return !seen.has(i.owner_gaii + "\n" + i.key);
      });
      if (!withValues) return rows.concat(theirs.map(function(i) {
        return discoverRow(i, false);
      }));
      const read = await mapAtMost(theirs, DISCOVER_READS_AT_ONCE, function(item) {
        return data.getPublic(item.owner_gaii, item.key).then(
          function(value) {
            return { item, value, error: null };
          },
          function(error) {
            return { item, value: null, error };
          }
        );
      });
      const failures = read.filter(function(r) {
        return r.error;
      });
      if (failures.length > 0 && failures.length === read.length) throw failures[0].error;
      read.forEach(function(r) {
        if (r.error || r.value == null) return;
        const row = discoverRow(r.item, false);
        row.value = r.value;
        rows.push(row);
      });
      return rows;
    },
    // Search memory entries
    // opts: { visibility, agent, ownerScope } — scoping as in list().
    // Reads the CALLER's own identity set only; other people's public entries come from discover().
    async search(query, opts) {
      const params = scopeParams(opts);
      params.set("q", query);
      if (opts?.visibility) params.set("visibility", opts.visibility);
      const res = await authFetch2("/v1/memory/search?" + params.toString());
      if (!res.ok) throw refusal(res, "Failed to search memory");
      return res.data;
    },
    // Read another agent's public memory (no auth needed). ?soft=1: missing (or hidden)
    // keys resolve null via a clean 200 instead of logging a console 404.
    //
    // Returns the VALUE, deliberately unchanged: every published app reading this library expects
    // the bare value here, so widening the return type would break them all. To see how the value
    // was made, use getPublicEntry() below.
    async getPublic(gaii, key) {
      const res = await publicEntryResponse(gaii, key);
      return res === null ? null : res.data.value;
    },
    /**
     * The same public read, as a full entry: `{ key, value, visibility, version, …, provenance }`.
     *
     * WHY THIS EXISTS. The node serves an item's AI provenance on the envelope's `meta`, and
     * getPublic() returns `res.data.value` — so the statement about how the content was made was
     * being thrown away at the last hop, on the one read path published apps actually use. An app
     * could render a model-written article and have no way to say so, however carefully the writing
     * agent had declared it. This is the same READ-DIRECTION loss that had to be fixed in the
     * connector (ai-provenance-carry.ts v1.1.0, "read_provenance() never returns anything"); the
     * browser library had it too.
     *
     * `provenance` is `{ id, record, record_url }` or undefined when the node holds no record for
     * the item. Undefined means UNSTATED, and never "a person wrote it".
     */
    async getPublicEntry(gaii, key) {
      const res = await publicEntryResponse(gaii, key);
      return res === null ? null : withProvenance(res);
    },
    /**
     * This app's config: the values its owner set for the fields the app declares in its
     * `<script type="application/json" id="aimeat-config">` block, with the declared defaults filled
     * in. The OWNER's values, whoever opened the app, signed in or not, which is why a config field
     * is never a secret. Resolves null on a page that is not a served app, or when the node says the
     * app is not found. A read that fails in any other way (a refusal, the network, an answer that is
     * not JSON) throws, with the node's `code` when it sent one: a config the app could not read is
     * not a config the app does not have.
     * @returns {Promise<Record<string, string|number|boolean>|null>}
     */
    async appConfig() {
      const view = await appConfigView();
      return view && view.values || null;
    },
    /**
     * Where this installed copy's workspace for a contract the app declares in its
     * `<script type="application/json" id="aimeat-workspace">` block is: `{ organism_id, workspace_id,
     * name }`, made when a set was installed. Resolves null when no install made one (the app was not
     * installed from a set, or the page is not a served app); the app then finds or creates its own.
     * A read that fails throws, as appConfig() does, so a refused read never leads the app to create a
     * second workspace beside the one the install made.
     * @param {string} contract e.g. "aimeat.backoffice/1"
     * @returns {Promise<{ organism_id: string, workspace_id: string, name?: string }|null>}
     */
    async appWorkspace(contract) {
      if (typeof contract !== "string" || !contract) return null;
      const view = await appConfigView();
      const links = view && view.workspaces;
      return links && links[contract] || null;
    },
    /**
     * Run an extension action and resolve with its result. A signed-in person calls as themselves; with
     * nobody signed in, the call goes without a sign-in and only an action whose manifest says
     * `public: true` answers (any other throws with code UNAUTHORIZED). A visitor's run reads and never
     * writes, so a reader page can list a catalogue or open a free episode for anyone. A refusal throws
     * with the node's `code` (EXTENSION_ERROR, EXTENSION_INACTIVE, RATE_LIMITED, …).
     * @param {string} ext The extension's name as the node gave it (`owner/name` for one installed since
     *   2026-10-25, a bare `name` for a shipped or older one), with `/instanceId` for one copy of it.
     * @param {string} actionId
     * @param {object} [input]
     * @returns {Promise<any>}
     */
    /**
     * Whether the signed-in person is a verified adult: { verified, method, verified_at }, never a birth
     * date. `method` is 'ftn' (bank identification), 'eudiw' (EUDI wallet) or 'credit-card' (a payment
     * with a credit card). Nobody signed in reads as not verified. Show adult content only when
     * `verified` is true, and gate it in the extension too (ctx.caller.adult), not only in the page.
     * @returns {Promise<{ verified: boolean, method: string|null, verified_at: string|null }>}
     */
    async adultStatus() {
      const auth = window.AIMEAT && window.AIMEAT.auth;
      if (!(auth && auth.getSession && auth.getSession())) return { verified: false, method: null, verified_at: null };
      const res = await authFetch2("/v1/ghii/me/adult");
      if (!res.ok) throw refusal(res, "The adult check could not be read.");
      return res.data;
    },
    /**
     * Run an action of an extension and answer what it returns. Sent with the signed-in person's
     * session when there is one, and without any credential otherwise, so a public action also works
     * for a visitor. A refusal throws, with the extension's own code and message.
     * @param {string} ext  `name`, `name/instanceId`, `owner/name` or `owner/name/instanceId`
     * @param {string} actionId
     * @param {Record<string, any>} [input]
     * @returns {Promise<any>} the action's `data`
     */
    async action(ext, actionId, input) {
      const parts = String(ext).split("/");
      const segments = parts.length === 3 ? [parts[0] + "/" + parts[1], parts[2]] : parts;
      const path = "/v1/ext/" + segments.map(encodeURIComponent).join("/") + "/" + encodeURIComponent(actionId);
      const held = purchasesHeader(thisApp());
      const opts = { method: "POST", body: JSON.stringify(input || {}), headers: held };
      const auth = window.AIMEAT && window.AIMEAT.auth;
      const signedIn = !!(auth && auth.getSession && auth.getSession());
      let res;
      if (signedIn) {
        res = await authFetch2(path, opts);
      } else {
        const r = await fetch(NODE_URL + path, { ...opts, headers: { "Content-Type": "application/json", ...held } });
        res = await r.json().catch(() => ({ ok: false, error: { code: "HTTP_" + r.status, message: "The action did not answer (HTTP " + r.status + ")." } }));
      }
      if (!res || !res.ok) throw refusal(res, "The action failed.", "EXTENSION_ERROR");
      return res.data;
    }
  };
  attach("data", data);
})();
