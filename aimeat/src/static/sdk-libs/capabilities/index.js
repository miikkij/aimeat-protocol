/**
 * @file capabilities/index.js
 * @description The aimeat-capabilities library (SDK-libs migration Phase 1). Exposes
 *   AIMEAT.capabilities — discovery (list/search/get), invocation (client-side cortex + server-side
 *   /v1/capabilities/:id/invoke), management (create/update/delete/mine), testing and vouching, all
 *   over the AIMEAT.auth session. Componentized ESM source esbuild bundles to the IIFE served,
 *   unchanged, at /v1/libs/aimeat-capabilities.js. Ported verbatim from lib-capabilities.ts.
 * @structure imports getSession/authFetch (session) + attach (namespace); loadCortexLib(); the
 *   `capabilities` object; attach('capabilities', …).
 * @usage <script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-capabilities.js"></script>
 *   await AIMEAT.capabilities.list(); await AIMEAT.capabilities.invoke('id', input);
 * @version-history
 *   v1.1.0 — 2026-12-25 — invoke() runs the cortex library of another account only when the app names
 *     the account ({ owner }) or loaded the library itself (security review portion 56).
 *   v1.0.3 — 2026-12-14 — list() sends the owner filter ({ owner }), so mine() lists only the
 *     signed-in account's own capabilities; it dropped the filter and answered the same as list().
 *   v1.0.2 — 2026-12-02 — nodeCortexLibUrl() parses with new URL in a try, not URL.canParse, which
 *     Safari has only from 17 (test/unit/safari-floor.test.ts).
 *   v1.0.1 — 2026-10-25 — secaudit2026oct22: invoke() of a cortex capability loads a script only from
 *     this node's /v1/cortex/<name>/libs/ for the cortex the record names (nodeCortexLibUrl), never
 *     an address taken from the record's usage text.
 *   v1.0.0 — 2026-07-19 — Migrated from src/routes/lib-capabilities.ts (SDK-libs migration Phase 1).
 */
import { makeSession } from '../_core/session.js';
const { getSession, authFetch } = makeSession('aimeat-capabilities.js');
import { attach } from '../_core/namespace.js';
import { NODE_URL, NODE_ID } from '../_core/config.js';
import { accountName } from '../_core/account-name.js';
import { appRef } from '../_core/app-ref.js';

// Cortex library cache (loaded libs stay in memory)
const _loadedCortex = {};

async function loadCortexLib(url) {
  if (_loadedCortex[url]) return;
  return new Promise(function (resolve, reject) {
    var s = document.createElement('script');
    s.src = url;
    s.onload = function () { _loadedCortex[url] = true; resolve(undefined); };
    s.onerror = function () { reject(new Error('Failed to load: ' + url)); };
    document.head.appendChild(s);
  });
}

/**
 * The address of a cortex library on THIS node for the cortex `ref` names ('cortex:<name>' or
 * '<name>'), or null when `raw` is anything else: another origin, another cortex, or a path that is
 * not /v1/cortex/<name>/libs/<file>.js. Exported for its unit test.
 */
function parseUrl(url, base) {
  try {
    return new URL(url, base);
  } catch {
    // An address that does not parse is an answer (null), not a failure to record.
    return null;
  }
}

export function nodeCortexLibUrl(raw, ref) {
  var name = String(ref || '').replace(/^cortex:/, '');
  if (!name || /[/\\?#]/.test(name)) return null;
  var base = NODE_URL || location.href;
  var baseUrl = parseUrl(base);
  var u = baseUrl && parseUrl(String(raw), base);
  if (!u) return null;
  var nodeOrigin = baseUrl.origin;
  if (u.origin !== nodeOrigin && u.origin !== location.origin) return null;
  var prefix = '/v1/cortex/' + encodeURIComponent(name) + '/libs/';
  if (u.pathname.indexOf(prefix) !== 0) return null;
  var file = u.pathname.slice(prefix.length);
  if (!/^[A-Za-z0-9._-]+\.m?js$/.test(file) || file.indexOf('..') !== -1) return null;
  return u.origin + u.pathname;
}

/** The accounts that hold what came with the node (services/capabilities/aggregator.ts): nobody can register them. */
const NODE_ACCOUNTS = ['system', 'operator'];

/**
 * May invoke() run the cortex of the account `ownerGhii`? A cortex library runs in this page with the
 * person's session, so an account's library runs when the page already belongs to it (the signed-in
 * person, the account that owns the app), when it came with the node, or when the app named the account.
 * A record that names no owner is not from this node's own list and is answered as before.
 */
function mayRunCortexOf(ownerGhii, named) {
  var owner = accountName(ownerGhii);
  if (!owner || NODE_ACCOUNTS.indexOf(owner) >= 0) return true;
  var session = getSession();
  var app = appRef();
  return [session.ghii || session.owner, app && app.owner, named].some(function (who) {
    return !!who && accountName(who) === owner;
  });
}

/** Did the page load this library with a script element of its own? Then the app chose it. */
function pageLoaded(url) {
  return Array.from(document.scripts || []).some(function (s) {
    var u = s.src ? parseUrl(s.src, location.href) : null;
    return !!u && u.origin + u.pathname === url;
  });
}

const capabilities = {

  // ── Discovery ──

  async list(filters) {
    var params = new URLSearchParams();
    if (filters) {
      if (filters.search) params.set('search', filters.search);
      if (filters.tags) params.set('tags', filters.tags.join(','));
      if (filters.callable !== undefined) params.set('callable', String(filters.callable));
      if (filters.authRequired) params.set('authRequired', filters.authRequired);
      if (filters.source_type) params.set('source_type', filters.source_type);
      if (filters.status) params.set('status', filters.status);
      // The owning account's GHII (owner@node): the node keeps the rows whose ownerGhii is this.
      if (filters.owner) params.set('owner', filters.owner);
      if (filters.page) params.set('page', String(filters.page));
      if (filters.per_page) params.set('per_page', String(filters.per_page));
    }
    var qs = params.toString();
    var res = await authFetch('/v1/capabilities' + (qs ? '?' + qs : ''));
    if (!res.ok) throw new Error(res.error?.message || 'Failed to list capabilities');
    return res.data;
  },

  async search(query) {
    return capabilities.list({ search: query });
  },

  async get(id) {
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id));
    if (!res.ok) throw new Error(res.error?.message || 'Capability not found');
    return res.data;
  },

  // ── Invocation ──

  async invoke(id, input, opts) {
    var cap = await capabilities.get(id);
    var mode = (opts && opts.mode) || 'normal';

    // Client-side cortex invoke
    if (cap.source && cap.source.type === 'cortex') {
      var usage = cap.usage || '';
      // Load the cortex lib, but only from the node's own cortex route for the cortex the record
      // names. The usage text is the record author's documentation; an address in it pointing
      // anywhere else is never loaded into this app's page (secaudit2026oct22).
      var libMatch = usage.match(/loadScript\(['"]([^'"]+)['"]/);
      var libUrl = libMatch ? nodeCortexLibUrl(libMatch[1], cap.source.ref) : null;
      if (libMatch && !libUrl) {
        throw new Error('This cortex capability names a library outside this node\'s cortex route for "'
          + String(cap.source.ref || '') + '", so it was not loaded. Load the library yourself with loadScript() if you trust it.');
      }
      if (!mayRunCortexOf(cap.ownerGhii, opts && opts.owner) && !(libUrl && pageLoaded(libUrl))) {
        var whose = accountName(cap.ownerGhii);
        throw Object.assign(new Error('The cortex "' + String(cap.source.ref || '').replace(/^cortex:/, '') + '" is the account '
          + whose + '\'s, and its code would run in this page with the signed-in person\'s session, so it was not run. '
          + 'If the app trusts that account, name it: invoke(id, input, { owner: \'' + whose + '\' }).'),
        { code: 'CORTEX_OF_ANOTHER_ACCOUNT', owner: String(cap.ownerGhii) });
      }
      if (libUrl) await loadCortexLib(libUrl);
      // Find the export function
      if (cap.exports && cap.exports.length > 0) {
        // If id contains export name like "cortex:name:funcName"
        var parts = id.split(':');
        var funcName = parts.length >= 3 ? parts[2] : null;
        if (funcName) {
          // Search global scope for the function
          var fn = window[funcName] || (window.AIMEAT && window.AIMEAT[funcName]);
          if (typeof fn === 'function') {
            var start = performance.now();
            var result = await fn(input);
            var duration = Math.round(performance.now() - start);
            // Fire-and-forget telemetry
            try {
              authFetch('/v1/capabilities/' + encodeURIComponent(id) + '/telemetry', {
                method: 'POST',
                body: JSON.stringify({ duration_ms: duration, status: 'success' }),
              }).catch(function () {});
            } catch { /* telemetry is fire-and-forget */ }
            return result;
          }
        }
      }
      throw new Error('Cortex capability loaded but export function not found. Use direct loadScript() instead.');
    }

    // Server-side invoke (extensions, webhooks)
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id) + '/invoke' + (mode === 'raw' ? '?mode=raw' : ''), {
      method: 'POST',
      body: JSON.stringify({ input: input || {} }),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Invoke failed');
    return res.data.result !== undefined ? res.data.result : res.data;
  },

  // ── Management ──

  async create(record) {
    var res = await authFetch('/v1/capabilities', {
      method: 'POST',
      body: JSON.stringify(record),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to create capability');
    return res.data;
  },

  async update(id, updates) {
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id), {
      method: 'PUT',
      body: JSON.stringify(updates),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to update capability');
    return res.data;
  },

  async delete(id) {
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id), {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(res.error?.message || 'Failed to delete capability');
    return res.data;
  },

  // The signed-in account's own capabilities. A record names its owner as owner@node; an agent's
  // session names itself agent#owner@node, so the part after '#' is the owner it acts for.
  async mine() {
    var session = getSession();
    var who = String(session.ghii || session.owner || '');
    if (who.indexOf('#') >= 0) who = who.slice(who.indexOf('#') + 1);
    if (who && who.indexOf('@') < 0 && NODE_ID) who = who + '@' + NODE_ID;
    return capabilities.list({ owner: who });
  },

  // ── Testing ──

  async test(id, input) {
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id) + '/test', {
      method: 'POST',
      body: JSON.stringify({ input: input || {} }),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Test failed');
    return res.data;
  },

  // ── Vouching ──

  async vouch(id, comment) {
    var body = comment ? { comment } : {};
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id) + '/vouch', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(res.error?.message || 'Vouch failed');
    return res.data;
  },

  async unvouch(id) {
    var res = await authFetch('/v1/capabilities/' + encodeURIComponent(id) + '/vouch', {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error(res.error?.message || 'Unvouch failed');
    return res.data;
  },
};

attach('capabilities', capabilities);
