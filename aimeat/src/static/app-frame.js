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
 *     - the app's localStorage and sessionStorage, kept here per app, so an app written for plain
 *       browser storage keeps its data between visits (app-frame-shim.js is the frame's half);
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
  // The library's stored session, access token included (sdk-libs/auth/session.js persistSession). On the
  // shared app host it is not written to the browser: the library asks this page again on every load and
  // drops what it stored, so the copy has no use there, and that origin keeps every such app's data.
  var NOT_KEPT = node ? 'aimeat_session' : '';

  document.title = file;

  // ── The app's storage, kept on this page per app ──
  function readArea(store, key) {
    var out = Object.create(null);
    try {
      var v = JSON.parse(store.getItem(key) || '{}');
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        Object.keys(v).forEach(function (k) { if (typeof v[k] === 'string' && k !== NOT_KEPT) out[k] = v[k]; });
      }
    } catch (e) { /* no storage, or not ours: start empty */ }
    return out;
  }
  function sizeOf(map) {
    var n = 0;
    Object.keys(map).forEach(function (k) { n += k.length + map[k].length; });
    return n;
  }
  function local() { try { return window.localStorage; } catch (e) { return null; } }
  function session() { try { return window.sessionStorage; } catch (e) { return null; } }
  /** What an area is written as: all of it but the library's session on the shared app host. */
  function written(map) {
    return JSON.stringify(map, function (k, v) { return NOT_KEPT && k === NOT_KEPT ? undefined : v; });
  }

  // The published app and its draft are two sides, and neither gets what the other holds: somebody else may
  // have written the draft. A side is its storage keys, the app's data and the grant given in the window.
  // Which side a frame is on is decided from the address it is built with, never by a message of its code.
  var sides = {};
  function sideOf(draft) {
    var name = draft ? 'draft' : 'live';
    if (!sides[name]) {
      var at = kept + (draft ? '|draft' : '');
      var ls = local() ? readArea(local(), 'aimeat_frame_ls:' + at) : Object.create(null);
      var ss = session() ? readArea(session(), 'aimeat_frame_ss:' + at) : Object.create(null);
      sides[name] = {
        unpublished: draft, keys: { ls: 'aimeat_frame_ls:' + at, ss: 'aimeat_frame_ss:' + at },
        areas: { ls: ls, ss: ss }, sizes: { ls: sizeOf(ls), ss: sizeOf(ss) },
        // The grant the person gave in the window, on the shared app host (renewed below).
        given: null, changed: false,
      };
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
  function build(target) {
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
      try { if (ls) ls.setItem(s.keys.ls, written(s.areas.ls)); } catch (e) {
        try { console.warn('[aimeat] this browser has no room left for the app\'s data; it is kept until the page closes.'); } catch (e2) { /* no console */ }
      }
      try { if (ss) ss.setItem(s.keys.ss, written(s.areas.ss)); } catch (e) { /* the same, for this tab */ }
    });
    // The frame's name is never written here: a later document of the frame could read it. A reload
    // inside the frame asks for a new frame instead (rebuild), which starts from what the app wrote.
  }
  function schedule() { if (!flushTimer) flushTimer = setTimeout(flush, 250); }
  window.addEventListener('pagehide', function () { if (flushTimer) { clearTimeout(flushTimer); flush(); } });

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
  function reply(e, id, op, result) { send(e, { type: 'aimeat_frame_res', id: id, op: op, result: result === undefined ? null : result }); }

  /**
   * The visible grant flow for this page's app (app-frame-core.js). The redirect is this page's own
   * address, which the node binds to this app. When the browser stops the window, a click on the bar
   * opens it.
   */
  function consent(scope, manage, prompt, lang) {
    var redirect = node ? location.origin + '/' + encodeURIComponent(owner) + '/' + encodeURIComponent(file) : location.origin + location.pathname;
    // The side that asked keeps the grant, whichever one the frame is on when the person has decided.
    var asker = side;
    return consentWindow(app, scope, manage, redirect, function (onOpen, onLater) { showBar(onOpen, onLater, lang); }, prompt,
      { node: node, unpublished: asker.unpublished, lang: lang, keep: node ? function (data) { asker.given = data; } : undefined });
  }

  /**
   * The grant the person gave in the window, on the shared app host. The node's session cookie does not
   * reach this address, so no grant comes without the person here; the one they gave is renewed with its
   * refresh token, which stays on this page and is gone when the page closes. Each side has its own.
   */
  function renewed(asker) {
    var was = asker.given;
    return fetch('/v1/app-grants/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ grant_type: 'refresh_token', refresh_token: was.refresh_token }, asker.unpublished ? { bytes: 'unpublished' } : {})),
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok || !j.data || !j.data.access_token) { asker.given = null; return null; }
        asker.given = Object.assign({}, was, j.data);
        return Object.assign({ ok: true }, forFrame(asker.given));
      })
      .catch(function () { return { ok: false, error: 'failed' }; });
  }

  /** The app's own grant with no window: renewed on the shared app host, asked of the node elsewhere. */
  function grant(scope) {
    var opts = { unpublished: side.unpublished };
    if (!side.given) return silentGrant(app, scope, opts);
    return renewed(side).then(function (r) { return r || silentGrant(app, scope, opts); });
  }

  function signOut() {
    // The node's session is on the node's own address, which this page cannot sign out of.
    side.given = null;
    if (node) return Promise.resolve({ ok: false, error: 'other_address' });
    // A person ends the node's session from an app with a click, and a click in the frame activates
    // this page too. An app that asks with no click just before is refused, which is what stops an app
    // signing its visitors out of the node on load. A browser without navigator.userActivation is not
    // asked, and signs out as the app-origin bridge always has.
    var ua = navigator.userActivation;
    if (ua && !ua.isActive) return Promise.resolve({ ok: false, error: 'no_gesture' });
    return signOutOfNode()
      .then(function () { return { ok: true }; })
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
