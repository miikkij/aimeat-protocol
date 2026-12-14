// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/live/ (+ _core/).
// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-live.js (with a per-node config prelude).
"use strict";
(() => {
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

  // src/static/sdk-libs/live/index.js
  var { getSession: getSession2 } = makeSession("aimeat-live.js");
  var es = null;
  var subscribers = [];
  var debounceTimer = null;
  var refCount = 0;
  var reconnectTimer = null;
  var reconnectDelay = 5e3;
  var everOpened = false;
  var MAX_RECONNECT_DELAY = 12e4;
  var DEBOUNCE_MS = 1e3;
  var pendingDomains = /* @__PURE__ */ new Set();
  var hadHiddenUpdate = false;
  var started = false;
  var isLeader = false;
  var bc = null;
  var leaderRelease = null;
  var leaderAbort = null;
  function connect() {
    refCount++;
    if (started) return;
    started = true;
    startShared();
  }
  function startShared() {
    var canShare = typeof BroadcastChannel !== "undefined" && typeof navigator !== "undefined" && navigator.locks;
    if (!canShare) {
      becomeLeader();
      return;
    }
    bc = new BroadcastChannel("aimeat-live");
    bc.onmessage = function(ev) {
      var m = ev.data;
      if (!m) return;
      if (m.type === "domains") ingestDomains(m.domains);
      else if (m.type === "follow" && isLeader && Array.isArray(m.workspaces)) followFromTab(m.workspaces);
      else if (m.type === "follow?" && !isLeader) announceFollowed();
    };
    leaderAbort = new AbortController();
    var abort = leaderAbort;
    var refused = function() {
      if (!abort.signal.aborted) becomeLeader();
    };
    try {
      navigator.locks.request("aimeat-live-leader", { mode: "exclusive", signal: abort.signal }, function() {
        return new Promise(function(release) {
          leaderRelease = release;
          becomeLeader();
        });
      }).catch(refused);
    } catch {
      refused();
    }
  }
  function becomeLeader() {
    if (isLeader) return;
    isLeader = true;
    _open();
    postToTabs({ type: "follow?" });
  }
  function announceFollowed() {
    if (!bc || isLeader) return;
    var mine = ownFollowedWorkspaces();
    if (mine.length) postToTabs({ type: "follow", workspaces: mine });
  }
  function followFromTab(list) {
    var added = false;
    list.forEach(function(w) {
      if (typeof w === "string" && !tabFollowed.has(w)) {
        tabFollowed.add(w);
        added = true;
      }
    });
    if (added && es && followedWorkspaces().join(",") !== openedFor) {
      es.close();
      es = null;
      _open();
    }
  }
  function postToTabs(msg) {
    if (bc) {
      try {
        bc.postMessage(msg);
      } catch {
      }
    }
  }
  function relay(domains) {
    postToTabs({ type: "domains", domains });
  }
  var WORKSPACE_PREFIX = "workspace:";
  var MAX_FOLLOWED = 8;
  var openedFor = "";
  var tabFollowed = /* @__PURE__ */ new Set();
  function ownFollowedWorkspaces() {
    var out = [];
    for (var i = 0; i < subscribers.length; i++) {
      var ds = subscribers[i].domains;
      if (!ds) continue;
      ds.forEach(function(d) {
        if (typeof d === "string" && d.indexOf(WORKSPACE_PREFIX) === 0) {
          var w = d.slice(WORKSPACE_PREFIX.length);
          if (out.indexOf(w) < 0) out.push(w);
        }
      });
    }
    return out;
  }
  function followedWorkspaces() {
    var out = ownFollowedWorkspaces();
    tabFollowed.forEach(function(w) {
      if (out.indexOf(w) < 0) out.push(w);
    });
    return out.slice(0, MAX_FOLLOWED);
  }
  function signedInSession() {
    var auth = typeof window !== "undefined" && window.AIMEAT && window.AIMEAT.auth || null;
    return auth && typeof auth.getSession === "function" && auth.getSession() ? getSession2() : null;
  }
  async function ticketFor(workspaces) {
    var session = signedInSession();
    var body = workspaces.length ? JSON.stringify({ workspaces }) : void 0;
    if (session) {
      var r = await session.fetch("/v1/events/ticket", body ? { method: "POST", headers: { "Content-Type": "application/json" }, body } : { method: "POST" });
      return r && r.ok && r.data && r.data.ticket ? r.data.ticket : null;
    }
    if (!workspaces.length) return null;
    var resp = await fetch(NODE_URL + "/v1/events/visitor-ticket", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      credentials: "omit"
    });
    if (!resp.ok) throw new Error("visitor ticket: HTTP " + resp.status);
    var j = await resp.json();
    return j && j.data && j.data.ticket ? j.data.ticket : null;
  }
  async function _open() {
    try {
      var workspaces = followedWorkspaces();
      openedFor = workspaces.join(",");
      var ticket = await ticketFor(workspaces);
      if (!ticket) {
        scheduleReconnect();
        return;
      }
      es = new EventSource(NODE_URL + "/v1/events?ticket=" + encodeURIComponent(ticket));
      es.onopen = function() {
        reconnectDelay = 5e3;
        if (everOpened) {
          ingestDomains(null);
          relay(null);
        }
        everOpened = true;
      };
      es.onmessage = function(event) {
        reconnectDelay = 5e3;
        var domains = null;
        try {
          var p = JSON.parse(event.data);
          if (Array.isArray(p.domains)) domains = p.domains;
        } catch {
        }
        ingestDomains(domains);
        relay(domains);
      };
      es.onerror = function() {
        if (es) {
          es.close();
          es = null;
        }
        scheduleReconnect();
      };
    } catch {
      scheduleReconnect();
    }
  }
  function ingestDomains(domains) {
    if (domains === null) pendingDomains = null;
    else if (pendingDomains !== null) domains.forEach(function(d) {
      pendingDomains.add(d);
    });
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flushDomains, DEBOUNCE_MS);
  }
  function flushDomains() {
    if (typeof document !== "undefined" && document.hidden) {
      hadHiddenUpdate = true;
      return;
    }
    var dset = pendingDomains;
    pendingDomains = /* @__PURE__ */ new Set();
    dispatch(dset);
  }
  function dispatch(dset) {
    try {
      window.dispatchEvent(new CustomEvent("aimeat-live-update", { detail: { domains: dset } }));
    } catch {
    }
    var list = subscribers.slice();
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (dset === null || s.domains === null) {
        try {
          s.fn(dset);
        } catch {
        }
        continue;
      }
      var it = dset.values ? dset.values() : dset[Symbol.iterator]();
      var hit = false, n;
      while (!(n = it.next()).done) {
        if (s.domains.has(n.value)) {
          hit = true;
          break;
        }
      }
      if (hit) {
        try {
          s.fn(dset);
        } catch {
        }
      }
    }
  }
  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    if (refCount > 0 && isLeader) {
      reconnectTimer = setTimeout(function() {
        if (refCount > 0) _open();
      }, reconnectDelay);
      reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
    }
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", function() {
      if (!document.hidden && hadHiddenUpdate) {
        hadHiddenUpdate = false;
        pendingDomains = null;
        flushDomains();
      }
    });
  }
  function disconnect() {
    refCount = Math.max(0, refCount - 1);
    if (refCount === 0) {
      started = false;
      if (es) {
        es.close();
        es = null;
      }
      if (leaderAbort) {
        try {
          leaderAbort.abort();
        } catch {
        }
        leaderAbort = null;
      }
      if (leaderRelease) {
        try {
          leaderRelease();
        } catch {
        }
        leaderRelease = null;
      }
      isLeader = false;
      if (bc) {
        try {
          bc.close();
        } catch {
        }
        bc = null;
      }
      clearTimeout(debounceTimer);
      clearTimeout(reconnectTimer);
      reconnectDelay = 5e3;
      everOpened = false;
      pendingDomains = /* @__PURE__ */ new Set();
      hadHiddenUpdate = false;
      tabFollowed = /* @__PURE__ */ new Set();
      openedFor = "";
    }
  }
  function subscribe(domains, fn, opts) {
    if (typeof domains === "function") {
      opts = fn;
      fn = domains;
      domains = null;
    }
    opts = opts || {};
    var prefixes = opts.keyPrefix ? Array.isArray(opts.keyPrefix) ? opts.keyPrefix.slice() : [opts.keyPrefix] : null;
    var minInterval = opts.minIntervalMs > 0 ? opts.minIntervalMs : 0;
    var counts = /* @__PURE__ */ Object.create(null);
    var lastCall = 0;
    var probing = false;
    var primed = !prefixes;
    var held;
    var trailingTimer = null;
    var active = true;
    function pass(dset) {
      lastCall = Date.now();
      try {
        fn(dset);
      } catch {
      }
    }
    function hold(dset) {
      if (held === null) return;
      if (dset === null) {
        held = null;
        return;
      }
      if (held === void 0) held = /* @__PURE__ */ new Set();
      dset.forEach(function(d) {
        held.add(d);
      });
    }
    function take() {
      var d = held;
      held = void 0;
      return d;
    }
    function gate(dset) {
      if (!active) return;
      hold(dset);
      schedule();
    }
    function schedule() {
      if (!active || held === void 0) return;
      var wait = minInterval ? minInterval - (Date.now() - lastCall) : 0;
      if (wait > 0) {
        if (!trailingTimer) {
          trailingTimer = setTimeout(function() {
            trailingTimer = null;
            if (typeof document !== "undefined" && document.hidden) {
              held = void 0;
              hadHiddenUpdate = true;
              return;
            }
            schedule();
          }, wait);
        }
        return;
      }
      run();
    }
    function run() {
      if (!prefixes) {
        pass(take());
        return;
      }
      if (probing) return;
      var dset = take();
      probing = true;
      Promise.all(prefixes.map(function(p) {
        var qs = "count=true&prefix=" + encodeURIComponent(p) + (opts.agent ? "&agent=" + encodeURIComponent(opts.agent) : opts.ownerScope ? "&owner_scope=true" : "");
        return getSession2().fetch("/v1/memory?" + qs).then(function(r) {
          var c = r && r.data && typeof r.data.count === "number" ? r.data.count : null;
          return { prefix: p, count: c };
        }).catch(function() {
          return { prefix: p, count: null };
        });
      })).then(function(res) {
        probing = false;
        var changed = false;
        res.forEach(function(r) {
          if (r.count == null) return;
          if (counts[r.prefix] !== r.count) {
            changed = true;
            counts[r.prefix] = r.count;
          }
        });
        if (!primed) {
          primed = true;
          if (res.every(function(r) {
            return r.count != null;
          })) {
            schedule();
            return;
          }
        }
        if (changed) pass(dset);
        schedule();
      }).catch(function() {
        probing = false;
        schedule();
      });
    }
    var entry = { domains: domains ? new Set(domains) : null, fn: gate };
    subscribers.push(entry);
    connect();
    if (isLeader && es && followedWorkspaces().join(",") !== openedFor) {
      es.close();
      es = null;
      _open();
    } else if (!isLeader) announceFollowed();
    return function() {
      active = false;
      clearTimeout(trailingTimer);
      trailingTimer = null;
      held = void 0;
      var i = subscribers.indexOf(entry);
      if (i >= 0) {
        subscribers.splice(i, 1);
        disconnect();
      }
    };
  }
  attach("live", {
    connect,
    disconnect,
    subscribe,
    onUpdate: function(fn) {
      return subscribe(null, fn);
    }
  });
})();
