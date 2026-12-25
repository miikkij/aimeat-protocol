/**
 * @file src/static/app-frame.js
 * @description The page that holds a published app in an isolated frame (the node's own origin).
 *   A node that several people share and that has no app origin serves app-frame.html at the app's
 *   own address to a browser that opens the app (routes/apps/inline-frame.ts). This script builds ONE
 *   iframe whose origin is opaque (the `sandbox` attribute without allow-same-origin, the same flags
 *   the app's own response carries) and answers that frame, and nothing else:
 *     - sign-in: it asks /v1/auth/app-grant-silent for the APP's own scoped grant, with the session
 *       cookie this page can send and the frame cannot, and hands the frame the access token;
 *     - consent: the visible grant flow (PKCE, the node's consent page in a window of its own) for
 *       another person's app, or for a person who is not signed in;
 *     - sign-out of the node, which the frame cannot reach;
 *     - the app's localStorage and sessionStorage, kept here per app and person, so an app written for
 *       plain browser storage keeps its data between visits (app-frame-shim.js is the frame's half);
 *     - the page title.
 *   The node's session never leaves this page. The frame gets the app's grant and the app's own data.
 *
 *   A node with an app host serves the same page for an app whose own address the operator switched off,
 *   on the address such apps share (routes/subdomains.ts). No app's code has that origin, on any route
 *   (middleware/shared-app-host.ts holds it), so the consent page can hand the code to this page there,
 *   as it cannot to an opaque document. The session cookie does not reach that address: the person
 *   signs in at their press, never silently.
 *
 *   The page acts on a message only when it carries the frame's secret (app-frame-core.js fromFrame):
 *   every document the sandboxed frame loads has the origin 'null', a foreign page a link opened in
 *   it included. The secret and the app's storage reach the frame once, in its name at creation, and
 *   the frame support script clears the name; the page never writes the name again. A document that
 *   starts with no boot data (a reload inside the frame) asks for a new frame, and the page builds
 *   one at the app's own address with a new secret. Answers that carry a grant go back on the
 *   MessagePort the request brought, which belongs to the document that asked and to no later one.
 * @structure appFromPath · the storage areas · build(src) the frame · onMessage → boot / login /
 *   consent / logout / store / title / the legacy aimeat-request-auth · the bar shown when a browser
 *   blocks the window. The grant, the consent window, the secret and the refresh-token rule are
 *   app-frame-core.js, shared with the App Catalog's preview.
 * @usage Served at /app-frame.js as a module; referenced by app-frame.html.
 * @version-history
 *   v1.6.0 — 2026-12-25 — Security review portion 55. An app's data has the person's name in its key: another
 *     person who signs in gets a new frame with their own, a sign-out leaves a frame for nobody, and the
 *     same person finds their data again. Data from before goes once to the person the library's record in
 *     it names; data that names nobody stays the area of nobody. The library's session is written on
 *     neither address. A renewal that got no answer from the node keeps the grant.
 *   2026-12-24 — A sign-out from the frame also ends this browser's push notifications for the account
 *     (app-frame-core.js signOutOfNode; security review, item 32.1).
 *   2026-12-23 — The bar's button names what it opens, in English and Spanish as in Finnish.
 *   v1.5.0 — 2026-12-22 — Holds an app on the shared app host too (security review portion 30): the node names
 *     the app and its origin, the consent window opens on the node, and the grant given there is renewed
 *     here. A draft's consent window says the code is unpublished, as the silent sign-in does. A draft has
 *     its own storage and its own grant, on the node's address too, and the library's stored session is
 *     not written to the browser on the shared app host.
 *   v1.4.0 — 2026-12-21 — The consent request's `prompt` 'key' reaches the consent window as 'create' does.
 *   v1.3.1 — 2026-10-07 — The storage area is picked by a constant, not by the message's value (code
 *     scanning alert 1699). The areas were null-prototype objects already, so nothing changes in use.
 *   v1.3.0 — 2026-10-05 — Secaudit 2026-10, WEB-1 and WEB-2. A message counts only with the frame's
 *     secret; the storage is no longer written back into the frame's name after each change (a foreign
 *     page in the frame read the app's storage, the SDK's access token in it, from window.name); a
 *     frame document without boot data gets a new frame; grant answers go back on the request's
 *     MessagePort; a draft (`?preview=`) asks the node as unpublished code.
 *   v1.2.0 — 2026-10-04 — The consent request's `prompt` ('create') reaches the consent window, so
 *     signIn({ register: true }) opens on the create-account form in the isolated frame too.
 *   v1.1.0 — 2026-09-26 — A module: the grant, the consent window and forFrame moved unchanged to
 *     app-frame-core.js, which the App Catalog's preview now uses too. The page tells the frame its
 *     own origin in the boot data.
 *   v1.0.0 — 2026-09-25 — Initial (audit A7-1: apps on shared nodes without an app origin).
 */
import { silentGrant, consentWindow, forFrame, frameSecret, bootName as nameFor, fromFrame, signOutOfNode, FRAME_BOOT } from './app-frame-core.js';

(function () {
  'use strict';

  // On the shared app host the node names the app and its own origin on <body> (inline-frame.ts): the
  // path there may leave out the file ending, and the sign-in window opens on the node. '' everywhere else.
  var named = document.body.dataset || {};
  var node = named.aimeatNode || '';
  var owner, file;
  if (node) {
    var cut = String(named.aimeatApp || '').indexOf('/');
    if (cut <= 0) return;
    owner = named.aimeatApp.slice(0, cut);
    file = named.aimeatApp.slice(cut + 1);
  } else {
    var match = /^\/v1\/apps\/([^/]+)\/([^/]+)$/.exec(location.pathname);
    if (!match) return;
    try { owner = decodeURIComponent(match[1]); file = decodeURIComponent(match[2]); } catch (e) { return; }
  }
  var app = owner + '/' + file;

  // The same flags as APP_FRAME_SANDBOX in src/utils/app-csp.ts, which the app's response carries as
  // a CSP `sandbox` directive; a browser applies both, and test/unit/app-frame.test.ts holds them
  // equal. allow-same-origin is never one of them.
  var SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox '
    + 'allow-downloads allow-pointer-lock allow-orientation-lock allow-presentation '
    + 'allow-top-navigation-by-user-activation';
  // Features the app may ask the person for, each behind the browser's own prompt.
  var ALLOW = 'camera; microphone; geolocation; fullscreen; clipboard-read; clipboard-write; autoplay; '
    + 'display-capture; screen-wake-lock; web-share; midi; picture-in-picture; accelerometer; gyroscope; magnetometer';
  // Characters per storage area, the same ceiling app-frame-shim.js keeps.
  var STORE_LIMIT = 1000000;
  // The node-wide choices an app follows until it makes one of its own.
  var FOLLOW = ['aimeat-lang', 'aimeat-theme', 'aimeat-palette'];
  // On the shared app host the key carries the account behind the name too (inline-frame.ts, `holder`).
  var kept = app + (named.aimeatHolder ? '|' + named.aimeatHolder : '');
  // The library's stored session, access token included (sdk-libs/auth/session.js persistSession). It is
  // never written to the browser here: the library asks this page again on every load, so the copy has no
  // use, and this origin keeps the data of every app that opens on it.
  var NOT_KEPT = 'aimeat_session';
  var AREA = { ls: 'aimeat_frame_ls:', ss: 'aimeat_frame_ss:' };
  var GUEST = 'aimeat_frame_guest:';

  document.title = file;

  // ── Whose data it is ──
  // An area belongs to one person: its key ends with `|p:<ghii>`. An area with no name is what the app
  // keeps while nobody is signed in to it.
  /** The full name in a token, or '' when it cannot be read. */
  function personOf(token) {
    if (!token) return '';
    try {
      var part = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      var claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), function (c) { return c.charCodeAt(0); })));
      var name = typeof claims.owner === 'string' ? claims.owner : '';
      if (name.indexOf('@') > 0) return name;
      if (typeof claims.sub === 'string' && claims.sub.indexOf('@') > 0 && claims.sub.indexOf('#') < 0) return claims.sub;
      return name && typeof claims.node === 'string' && claims.node ? name + '@' + claims.node : '';
    } catch (e) {
      // Not a token this page reads: nobody is named.
      console.warn('[aimeat] whose a sign-in is could not be read:', e && e.message);
      return '';
    }
  }
  /** The person a stored session or a stored identity of the library names, or ''. */
  function personIn(text) {
    if (typeof text !== 'string') return '';
    try {
      var kept = JSON.parse(text);
      var full = kept && (typeof kept.ghii === 'string' ? kept.ghii : kept.ghii && kept.ghii.ghii);
      return typeof full === 'string' && full.indexOf('@') > 0 ? full : personOf(kept && kept.jwt);
    } catch (e) {
      // Not the library's record.
      console.warn('[aimeat] whose the stored sign-in is could not be read:', e && e.message);
      return '';
    }
  }

  // ── The app's storage, kept on this page per app and person ──
  function readArea(store, key) {
    var out = Object.create(null);
    try {
      var v = JSON.parse(store.getItem(key) || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        Object.keys(v).forEach(function (k) { if (typeof v[k] === 'string') out[k] = v[k]; });
      }
    } catch (e) { /* no storage, or not ours: start empty */ }
    return out;
  }
  function filled(map) { return Object.keys(map).length > 0; }

  /**
   * Areas from before the data had a name, of every app this address keeps: one that holds the library's
   * session or last identity goes to that person, once, and the session itself is removed. One that
   * names nobody stays the area of nobody, and no person who signs in gets it.
   */
  function nameOldAreas() {
    var ls = local(), ss = session();
    if (!ls) return;
    var keys = [];
    if (typeof ls.key === 'function' && typeof ls.length === 'number') {
      for (var i = 0; i < ls.length; i++) keys.push(String(ls.key(i)));
    } else keys = [AREA.ls + kept, AREA.ls + kept + '|draft'];
    keys.forEach(function (key) {
      if (key.indexOf(AREA.ls) !== 0 || key.indexOf('|p:') >= 0) return;
      var map = readArea(ls, key), at = key.slice(AREA.ls.length);
      var who = personIn(map[NOT_KEPT]) || personIn(map.aimeat_last_identity);
      if (!who && !(NOT_KEPT in map)) return;
      delete map[NOT_KEPT];
      try {
        if (!who) { ls.setItem(key, written(map)); return; }
        // Removed first: the browser's room may not hold both.
        ls.removeItem(key);
        if (ls.getItem(key + '|p:' + who) === null) ls.setItem(key + '|p:' + who, written(map));
        var tab = ss ? ss.getItem(AREA.ss + at) : null;
        if (tab === null) return;
        ss.removeItem(AREA.ss + at);
        if (ss.getItem(AREA.ss + at + '|p:' + who) === null) ss.setItem(AREA.ss + at + '|p:' + who, tab);
      } catch (e) { console.warn('[aimeat] an app\'s stored data could not be moved to its person:', e && e.message); }
    });
  }
  function sizeOf(map) {
    var n = 0;
    Object.keys(map).forEach(function (k) { n += k.length + map[k].length; });
    return n;
  }
  function local() { try { return window.localStorage; } catch (e) { return null; } }
  function session() { try { return window.sessionStorage; } catch (e) { return null; } }
  function storeOf(area) { return area === 'ls' ? local() : session(); }
  /** What an area is written as: all of it but the library's session. */
  function written(map) {
    return JSON.stringify(map, function (k, v) { return k === NOT_KEPT ? undefined : v; });
  }

  nameOldAreas();
  // The person whose area the frame has, '' for nobody. On the node's own address the node's pages keep
  // the session here, so the person is known before the app asks; the shared app host has no session.
  var person = '';
  try { if (!node && local()) person = personIn(local().getItem(NOT_KEPT)); } catch (e) { console.warn('[aimeat] the stored sign-in could not be read:', e && e.message); }

  // The published app and its draft are two sides, and neither gets what the other holds: somebody else may
  // have written the draft. A side is its storage keys, the app's data and the grant given in the window.
  // Which side a frame is on is decided from the address it is built with, never by a message of its code.
  var sides = {};
  function sideOf(draft) {
    var name = draft ? 'draft' : 'live';
    if (!sides[name]) {
      var s = {
        unpublished: draft, at: kept + (draft ? '|draft' : ''), keys: {}, areas: {}, sizes: {},
        // Nobody's area: what it held when this page opened it, and whether it was made since the data has
        // names, so that no person's data can be in it (`guest`). See adopt.
        opened: {}, guest: {},
        // The grant the person gave in the window, on the shared app host (renewed below).
        given: null, changed: false,
      };
      ['ls', 'ss'].forEach(function (area) {
        var store = storeOf(area);
        s.keys[area] = AREA[area] + s.at + (person ? '|p:' + person : '');
        s.areas[area] = store ? readArea(store, s.keys[area]) : Object.create(null);
        s.sizes[area] = sizeOf(s.areas[area]);
        if (person) return;
        s.opened[area] = Object.assign(Object.create(null), s.areas[area]);
        s.guest[area] = false;
        try { s.guest[area] = !filled(s.areas[area]) || (!!store && store.getItem(GUEST + s.at) === '1'); } catch (e) { console.warn('[aimeat] whose an app\'s stored data is could not be read:', e && e.message); }
      });
      sides[name] = s;
    }
    return sides[name];
  }
  // The side of the frame on the page now.
  var side = null;

  /** What the frame reads before its first byte: its own storage, the node's choices it follows, its secret. */
  function bootName(secret) {
    var ls = Object.create(null);
    Object.keys(side.areas.ls).forEach(function (k) { ls[k] = side.areas.ls[k]; });
    var store = local();
    FOLLOW.forEach(function (k) {
      if (k in ls || !store) return;
      try { var v = store.getItem(k); if (typeof v === 'string') ls[k] = v; } catch (e) { /* nothing to follow */ }
    });
    return nameFor({ origin: location.origin, secret: secret, ls: ls, ss: side.areas.ss });
  }

  // ── The frame ──
  var frame = null;
  var secret = '';

  /** The frame's address: this page's own path, its query with mode=frame, and a hash. A draft is opened with its preview token. */
  function frameSrc(search, hash) {
    var query = new URLSearchParams(search);
    query.set('mode', 'frame');
    return { src: location.pathname + '?' + query.toString() + (hash || ''), unpublished: query.has('preview') };
  }

  /** A new frame at `target`, with a new secret. The old frame, and whatever document it holds, goes. */
  var shown = null;
  function build(target) {
    shown = target;
    secret = frameSecret();
    side = sideOf(target.unpublished);
    var next = document.createElement('iframe');
    next.id = 'aimeat-app-frame';
    next.setAttribute('sandbox', SANDBOX);
    next.setAttribute('allow', ALLOW);
    next.setAttribute('allowfullscreen', '');
    next.setAttribute('title', file);
    next.name = bootName(secret);
    next.src = target.src;
    if (frame) frame.replaceWith(next); else document.body.appendChild(next);
    frame = next;
  }
  build(frameSrc(location.search, location.hash));

  // A document in the frame that found no boot data: a reload inside the frame, or a page the frame
  // navigated to. It gets a new frame at the app's own address, never the old frame's name. Bounded,
  // so a document that asks on every load cannot keep the page rebuilding.
  var rebuilds = [];
  function rebuild(path) {
    var now = Date.now();
    rebuilds = rebuilds.filter(function (t) { return now - t < 10000; });
    if (rebuilds.length >= 5) return;
    rebuilds.push(now);
    var url = null;
    try { url = new URL(typeof path === 'string' ? path : '', location.origin); } catch (e) { url = null; }
    // Only this app's own address; anything else is the address this page was opened with.
    if (url && url.origin === location.origin && url.pathname === location.pathname) build(frameSrc(url.search, url.hash));
    else build(frameSrc(location.search, location.hash));
  }

  var flushTimer = null;
  function flush() {
    flushTimer = null;
    var ls = local(), ss = session();
    Object.keys(sides).forEach(function (name) {
      var s = sides[name];
      if (!s.changed) return;
      s.changed = false;
      try {
        if (ls) { ls.setItem(s.keys.ls, written(s.areas.ls)); if (s.guest.ls) ls.setItem(GUEST + s.at, '1'); }
      } catch (e) {
        try { console.warn('[aimeat] this browser has no room left for the app\'s data; it is kept until the page closes.'); } catch (e2) { /* no console */ }
      }
      try {
        if (ss) { ss.setItem(s.keys.ss, written(s.areas.ss)); if (s.guest.ss) ss.setItem(GUEST + s.at, '1'); }
      } catch (e) { /* the same, for this tab */ }
    });
    // The frame's name is never written here: a later document of the frame could read it. A reload
    // inside the frame asks for a new frame instead (rebuild), which starts from what the app wrote.
  }
  function schedule() { if (!flushTimer) flushTimer = setTimeout(flush, 250); }
  function flushNow() { if (flushTimer) { clearTimeout(flushTimer); flush(); } }
  window.addEventListener('pagehide', flushNow);

  // ── Another person signs in, or the person signs out ──
  /** True when `who` has data of their own for this side of the app. */
  function hasOwn(s, who) {
    return ['ls', 'ss'].some(function (area) {
      return !!storeOf(area) && filled(readArea(storeOf(area), AREA[area] + s.at + '|p:' + who));
    });
  }
  /**
   * `who` signed in where nobody was, and has nothing kept here: the page goes on, and what the app
   * keeps becomes theirs. An area this version made holds only what was done with nobody signed in, so all
   * of it goes along. An older one can be another person's: they get what was written since the page
   * opened, and the rest stays nobody's.
   */
  function adopt(s, who) {
    ['ls', 'ss'].forEach(function (area) {
      var map = s.areas[area], before = s.opened[area], store = storeOf(area), old = s.keys[area], rest = Object.create(null);
      if (!s.guest[area]) {
        var mine = Object.create(null);
        Object.keys(map).forEach(function (k) {
          if (k in before) rest[k] = before[k];
          if (map[k] !== before[k]) mine[k] = map[k];
        });
        s.areas[area] = mine;
        s.sizes[area] = sizeOf(mine);
      }
      s.keys[area] = AREA[area] + s.at + '|p:' + who;
      try {
        if (!store) return;
        if (s.guest[area]) { store.removeItem(old); store.removeItem(GUEST + s.at); } else store.setItem(old, written(rest));
      } catch (e) { console.warn('[aimeat] the app\'s data from before the sign-in could not be put aside:', e && e.message); }
    });
    s.guest = {}; s.opened = {};
    s.changed = true;
    schedule();
  }

  var leaving = null;
  // Sign-outs so far: a grant asked before one is not a sign-in after it.
  var signOuts = 0;
  /**
   * The app asked for a grant and it is `who`'s. True when the frame was built anew with their own data;
   * the document that asked is gone then and gets no answer, and the new one asks by itself.
   */
  function settle(who, asker) {
    if (!who) return false;
    if (leaving) { clearTimeout(leaving); leaving = null; }
    if (who === person) return false;
    flushNow();
    var nobody = !person;
    person = who;
    sides = {};
    if (nobody && asker === side && !hasOwn(side, who)) {
      sides[side.unpublished ? 'draft' : 'live'] = side;
      adopt(side, who);
      return false;
    }
    var given = asker.given, draft = asker.unpublished;
    build(shown);
    sideOf(draft).given = given;
    return true;
  }
  /** After a sign-out the next person at this page gets nothing of this one: a new frame, for nobody. */
  function leave() {
    signOuts += 1;
    if (!person || leaving) return;
    // The library in the frame hears the answer and ends its token first.
    leaving = setTimeout(function () {
      leaving = null;
      flushNow();
      person = '';
      sides = {};
      build(shown);
    }, 1000);
  }

  function onStore(d) {
    // The constant, never the message's own value, indexes `areas`.
    var area = d.area === 'ls' ? 'ls' : d.area === 'ss' ? 'ss' : null;
    if (!area) return;
    var areas = side.areas, sizes = side.sizes, map = areas[area];
    if (d.action === 'clear') {
      areas[area] = Object.create(null);
      sizes[area] = 0;
    } else if (typeof d.key === 'string' && d.action === 'set' && typeof d.value === 'string') {
      var had = d.key in map ? d.key.length + map[d.key].length : 0;
      var next = sizes[area] - had + d.key.length + d.value.length;
      if (next > STORE_LIMIT) return;
      map[d.key] = d.value;
      sizes[area] = next;
    } else if (typeof d.key === 'string' && d.action === 'remove') {
      if (!(d.key in map)) return;
      sizes[area] -= d.key.length + map[d.key].length;
      delete map[d.key];
    } else {
      return;
    }
    side.changed = true;
    schedule();
  }

  // ── Answers to the frame ──
  /**
   * An answer goes back on the MessagePort the request brought. A port belongs to the document that
   * made it, so an answer that carries a grant cannot reach a page the frame navigated to after it
   * asked. A request without a port gets no answer.
   */
  function send(e, message) {
    var port = e.ports && e.ports[0];
    if (!port) return;
    try { port.postMessage(message); } catch (err) { /* the asking document is gone */ }
  }
  function reply(e, id, op, result) { if (result !== REBUILT) send(e, { type: 'aimeat_frame_res', id: id, op: op, result: result === undefined ? null : result }); }

  /**
   * The visible grant flow for this page's app (app-frame-core.js). The redirect is this page's own
   * address, which the node binds to this app. When the browser stops the window, a click on the bar
   * opens it.
   */
  function consent(scope, manage, prompt, lang) {
    var redirect = node ? location.origin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(file) : location.origin + location.pathname;
    // The side that asked keeps the grant, whichever one the frame is on when the person has decided.
    var asker = side, began = signOuts;
    return consentWindow(app, scope, manage, redirect, function (onOpen, onLater) { showBar(onOpen, onLater, lang); }, prompt,
      { node: node, unpublished: asker.unpublished, lang: lang, keep: node ? function (data) { asker.given = data; } : undefined })
      .then(function (r) { return r && r.access_token && began === signOuts && settle(personOf(r.access_token), asker) ? REBUILT : r; });
  }
  /** Stands for an answer nobody waits for any more: the frame that asked has been replaced (settle). */
  var REBUILT = {};

  /**
   * The grant the person gave in the window, on the shared app host. The node's session cookie does not
   * reach this address, so no grant comes without the person here; the one they gave is renewed with its
   * refresh token, which stays on this page and is gone when the page closes. Each side has its own. Only
   * the node's own refusal ends the grant: a lost connection, a rate limit or a node that restarts
   * answers `failed`, and the next request tries again.
   */
  function renewed(asker) {
    var was = asker.given;
    return fetch('/v1/app-grants/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ grant_type: 'refresh_token', refresh_token: was.refresh_token }, asker.unpublished ? { bytes: 'unpublished' } : {})),
    })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
      .then(function (a) {
        var j = a.j;
        if (!j || !j.ok || !j.data || !j.data.access_token) {
          var code = j && j.error && j.error.code;
          if (!code || code === 'RATE_LIMITED' || a.status === 429 || a.status >= 500) return { ok: false, error: 'failed' };
          // Another request renewed it meanwhile: that grant counts, and this refusal was for the old one.
          if (asker.given && asker.given !== was) return Object.assign({ ok: true }, forFrame(asker.given));
          asker.given = null;
          return null;
        }
        // Signed out while the answer was on its way: the grant is not taken back.
        if (!asker.given) return { ok: false, error: 'login_required' };
        asker.given = Object.assign({}, was, j.data);
        return Object.assign({ ok: true }, forFrame(asker.given));
      })
      .catch(function () { return { ok: false, error: 'failed' }; });
  }

  /** The app's own grant with no window: renewed on the shared app host, asked of the node elsewhere. */
  function grant(scope) {
    var opts = { unpublished: side.unpublished }, asker = side, began = signOuts;
    var got = side.given ? renewed(side).then(function (r) { return r || silentGrant(app, scope, opts); }) : silentGrant(app, scope, opts);
    return got.then(function (r) {
      if (r && r.ok && began === signOuts && settle(personOf(r.access_token), asker)) return REBUILT;
      if (r && r.error === 'login_required') forgetEnded();
      return r;
    });
  }
  /** The node has no session in this browser. A stored one that has run out would name its person at the next open. */
  function forgetEnded() {
    if (node || !person) return;
    try {
      var text = local().getItem(NOT_KEPT), jwt = text ? JSON.parse(text).jwt : '';
      if (!jwt || JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000 > Date.now()) return;
      local().removeItem(NOT_KEPT);
    } catch (e) { console.warn('[aimeat] the ended session could not be removed:', e && e.message); }
  }

  function signOut() {
    // The node's session is on the node's own address, which this page cannot sign out of.
    side.given = null;
    if (node) { leave(); return Promise.resolve({ ok: false, error: 'other_address' }); }
    // A person ends the node's session from an app with a click, and a click in the frame activates
    // this page too. An app that asks with no click just before is refused, which is what stops an app
    // signing its visitors out of the node on load. A browser without navigator.userActivation is not
    // asked, and signs out as the app-origin bridge always has.
    var ua = navigator.userActivation;
    if (ua && !ua.isActive) return Promise.resolve({ ok: false, error: 'no_gesture' });
    return signOutOfNode()
      .then(function (r) { if (r.ok) leave(); return r; })
      .catch(function () { return { ok: false }; });
  }

  // ── The bar, when a browser blocks the sign-in window ──
  var WORDS = {
    en: { text: 'Your browser blocked the sign-in window.', open: 'Open the window', later: 'Not now' },
    fi: { text: 'Selaimesi esti kirjautumisikkunan.', open: 'Avaa ikkuna', later: 'Ei nyt' },
    es: { text: 'Tu navegador bloqueó la ventana de inicio de sesión.', open: 'Abrir la ventana', later: 'Ahora no' },
  };
  /** The app's own language as its library told it, else the address, the stored choice, the browser. */
  function words(appLang) {
    var stored = '';
    try { stored = (local() && local().getItem('aimeat-lang')) || ''; } catch (e) { /* none */ }
    var asked = [appLang, new URLSearchParams(location.search).get('lang'), stored, String(navigator.language || '').slice(0, 2).toLowerCase()];
    for (var i = 0; i < asked.length; i++) if (asked[i] && Object.prototype.hasOwnProperty.call(WORDS, asked[i])) return WORDS[asked[i]];
    return WORDS.en;
  }
  function showBar(onOpen, onLater, appLang) {
    var old = document.getElementById('aimeat-frame-bar');
    if (old) old.remove();
    var w = words(appLang);
    var bar = document.createElement('div');
    bar.id = 'aimeat-frame-bar';
    bar.setAttribute('role', 'alert');
    var text = document.createElement('span');
    text.textContent = w.text;
    var open = document.createElement('button');
    open.type = 'button';
    open.className = 'primary';
    open.textContent = w.open;
    var later = document.createElement('button');
    later.type = 'button';
    later.textContent = w.later;
    open.addEventListener('click', function () { bar.remove(); onOpen(); });
    later.addEventListener('click', function () { bar.remove(); onLater(); });
    bar.appendChild(text);
    bar.appendChild(open);
    bar.appendChild(later);
    document.body.appendChild(bar);
    open.focus();
  }

  // ── The one door in ──
  window.addEventListener('message', function (e) {
    var d = e.data;
    // A frame document with no boot data asks for a new frame. No secret: it has none, and all the
    // request can cause is a fresh frame at this app's own address.
    if (frame && e.source === frame.contentWindow && e.origin === 'null' && d && typeof d === 'object' && d.type === FRAME_BOOT) {
      rebuild(d.path);
      return;
    }
    // Everything else: this page's own frame, sandboxed, and holding the secret this page gave it.
    if (!fromFrame(e, frame, secret)) return;
    if (d.type === 'aimeat_frame_store') { onStore(d); return; }
    if (d.type === 'aimeat_frame_title') { document.title = String(d.title || '').slice(0, 200) || file; return; }
    if (d.type === 'aimeat-request-auth') {
      // The older sandbox request (AIMEAT.auth.requestParentAuth): the app's own grant, never a session.
      grant('').then(function (r) {
        if (r === REBUILT) return;
        send(e, { type: 'aimeat-auth', jwt: r && r.ok ? r.access_token : null, nodeUrl: node || location.origin });
      });
      return;
    }
    if (d.type !== 'aimeat_frame_req' || typeof d.id !== 'string') return;
    if (d.op === 'login') grant(String(d.scope || '')).then(function (r) { reply(e, d.id, d.op, r); });
    else if (d.op === 'consent') consent(String(d.scope || ''), !!d.manage, d.prompt === 'create' || d.prompt === 'key' ? d.prompt : '',
      typeof d.lang === 'string' && Object.prototype.hasOwnProperty.call(WORDS, d.lang) ? d.lang : '').then(function (r) { reply(e, d.id, d.op, r); });
    else if (d.op === 'logout') signOut().then(function (r) { reply(e, d.id, d.op, r); });
    else reply(e, d.id, d.op, null);
  });
})();
