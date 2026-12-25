/**
 * @file src/static/app-frame-shim.js
 * @description The first script of an app that the node serves into an isolated frame. The node puts
 *   it in front of the app's own markup (routes/apps/inline-frame.ts), inline, so it runs before any
 *   line the app wrote. The frame's origin is opaque, and there the browser refuses localStorage,
 *   sessionStorage and document.cookie outright: an app that touches one of them without a try stops
 *   at that line. This script gives them back:
 *     - localStorage and sessionStorage start from the copy the frame page keeps for this app
 *       (app-frame.js hands it over in window.name, before the app's first byte), and every write
 *       goes back to that page to keep;
 *     - document.cookie works for as long as the page is open.
 *   It also marks the frame for the SDK (window.__AIMEAT_FRAME__: the page around it will ask the
 *   node for the app's own sign-in) and tells that page the app's title. Nothing here reaches the
 *   node's session: what the frame page hands over is the app's own data, and on request the app's
 *   own grant.
 *
 *   The boot data in window.name carries the secret the page around the frame admits messages by.
 *   This script takes it and clears window.name before any line of the app runs, so no later document
 *   of the frame (a page a link opened in it) can read the app's storage or the secret there. Every
 *   message to the page carries the secret; the SDK reads it from window.__AIMEAT_FRAME__.secret. A
 *   document that starts inside a frame with no boot data (a reload in the frame) asks the page for a
 *   new frame and stops, so the app never runs without its storage.
 *   The leading comment block is removed before the script is served (utils/app-frame-assets.ts).
 * @version-history
 *   v1.4.0 — 2026-12-25 — The boot data is read only inside a frame (security review portion 55).
 *   v1.3.0 — 2026-12-22 — A document with no frame page (withFrameShim standalone) runs on without one.
 *   v1.2.0 — 2026-10-05 — Secaudit 2026-10, WEB-1: the secret, window.name cleared at once, the
 *     request for a new frame when there is no boot data.
 *   v1.0.0 — 2026-09-25 — Initial (audit A7-1: apps on shared nodes without an app origin).
 *   v1.1.0 — 2026-09-26 — The page around the frame names its origin in the boot data, and the SDK
 *     reads it from window.__AIMEAT_FRAME__: the App Catalog's preview is written into its frame as
 *     srcdoc, which has no address of its own to take the origin from.
 */
(function () {
  'use strict';
  if (window.__AIMEAT_FRAME__) return;

  var PREFIX = 'aimeat-frame:';
  // Characters per storage area, the ceiling app-frame.js keeps for the same data.
  var LIMIT = 1000000;
  var framed = window.parent !== window;
  var boot = null;
  // Only a frame has a page of the node around it that named it. The name of a window belongs to
  // whichever page opened it, and what it says is not this app's storage.
  try {
    if (framed && typeof window.name === 'string' && window.name.indexOf(PREFIX) === 0) boot = JSON.parse(window.name.slice(PREFIX.length));
  } catch (e) { boot = null; }
  // Read once, then gone: a later document of this frame must not find the storage or the secret here.
  try { if (typeof window.name === 'string' && window.name.indexOf(PREFIX) === 0) window.name = ''; } catch (e) { /* nothing to clear */ }
  var secret = boot && typeof boot.secret === 'string' ? boot.secret : '';
  var hasHost = !!(boot && boot.v === 1 && secret) && framed;
  // The origin of the page around the frame, where it listens. It says so in the boot data; an older
  // page did not, and then it is the address this document was served from (a preview written into
  // the frame as srcdoc has no such address, which is why the page says it).
  var hostOrigin = boot && typeof boot.origin === 'string' && /^https?:\/\/[^/?#\s]+$/.test(boot.origin)
    ? boot.origin
    : location.protocol + '//' + location.host;

  // In a frame, with no boot data: a reload inside the frame (the name was cleared on the first load).
  // Ask the page for a new frame and stop here, before the app runs without its storage. Only the
  // node's own pages may frame these bytes (frame-ancestors 'self'), so the page that hears this is
  // the node's. A srcdoc preview has no address of its own, so it asks on '*'.
  // A document served with no page of the node's around it (window.__AIMEAT_NO_FRAME_PAGE__, an app on the
  // shared app host) has nobody to ask: it runs with the storage below for as long as it is open.
  if (framed && !boot && !window.__AIMEAT_NO_FRAME_PAGE__) {
    try {
      var srcdoc = location.protocol === 'about:';
      window.parent.postMessage({ type: 'aimeat_frame_boot', path: srcdoc ? '' : location.pathname + location.search + location.hash }, srcdoc ? '*' : hostOrigin);
    } catch (e) { /* the page is gone */ }
    try { window.stop(); } catch (e) { /* stopping is best effort; the write below ends the document */ }
    try { document.write('<plaintext hidden>'); } catch (e) { /* the document has ended already */ }
    return;
  }

  try {
    Object.defineProperty(window, '__AIMEAT_FRAME__', { value: Object.freeze({ v: 1, host: hasHost, origin: hostOrigin, secret: secret }) });
  } catch (e) { /* defined already */ }

  function post(message) {
    if (!hasHost) return;
    message.secret = secret;
    try { window.parent.postMessage(message, hostOrigin); } catch (e) { /* the page is gone */ }
  }

  function refused(read) {
    try { read(); return false; } catch (e) { return true; }
  }

  function quotaError() {
    try { return new DOMException('The quota has been exceeded.', 'QuotaExceededError'); } catch (e) {
      var err = new Error('The quota has been exceeded.');
      err.name = 'QuotaExceededError';
      return err;
    }
  }

  /** A Storage that behaves like the browser's, over a copy this page keeps and the frame page stores. */
  function makeStorage(area, initial) {
    var data = Object.create(null);
    var size = 0;
    if (initial && typeof initial === 'object') {
      Object.keys(initial).forEach(function (k) {
        if (typeof initial[k] === 'string') { data[k] = initial[k]; size += k.length + initial[k].length; }
      });
    }
    function send(action, key, value) { post({ type: 'aimeat_frame_store', area: area, action: action, key: key, value: value }); }
    var api = {
      getItem: function (k) { k = String(k); return k in data ? data[k] : null; },
      setItem: function (k, v) {
        k = String(k); v = String(v);
        var next = size - (k in data ? k.length + data[k].length : 0) + k.length + v.length;
        if (next > LIMIT) throw quotaError();
        data[k] = v; size = next; send('set', k, v);
      },
      removeItem: function (k) {
        k = String(k);
        if (!(k in data)) return;
        size -= k.length + data[k].length; delete data[k]; send('remove', k);
      },
      clear: function () { data = Object.create(null); size = 0; send('clear'); },
      key: function (i) { var keys = Object.keys(data); i = Number(i); return i >= 0 && i < keys.length ? keys[i] : null; },
    };
    Object.defineProperty(api, 'length', { configurable: true, get: function () { return Object.keys(data).length; } });
    // A Proxy, so `localStorage.x = '1'`, `localStorage.x`, `delete localStorage.x`, Object.keys and
    // JSON.stringify(localStorage) all work the way an app written for the real one expects.
    return new Proxy(api, {
      get: function (t, p) {
        if (p in api) return api[p];
        return typeof p === 'string' && p in data ? data[p] : undefined;
      },
      set: function (t, p, v) { if (typeof p === 'string' && !(p in api)) api.setItem(p, v); return true; },
      deleteProperty: function (t, p) { if (typeof p === 'string' && !(p in api)) api.removeItem(p); return true; },
      has: function (t, p) { return p in api || (typeof p === 'string' && p in data); },
      ownKeys: function () { return Object.keys(data); },
      getOwnPropertyDescriptor: function (t, p) {
        if (typeof p === 'string' && !(p in api) && p in data) return { value: data[p], writable: true, enumerable: true, configurable: true };
        return undefined;
      },
    });
  }

  function install(name, value) {
    try { Object.defineProperty(window, name, { configurable: true, enumerable: true, get: function () { return value; } }); } catch (e) { /* the browser keeps its own */ }
  }

  if (refused(function () { return window.localStorage.length; })) install('localStorage', makeStorage('ls', boot && boot.ls));
  if (refused(function () { return window.sessionStorage.length; })) install('sessionStorage', makeStorage('ss', boot && boot.ss));

  if (refused(function () { return document.cookie; })) {
    var jar = Object.create(null);
    try {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function () { return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; '); },
        set: function (v) {
          var parts = String(v).split(';');
          var eq = parts[0].indexOf('=');
          if (eq < 0) return;
          var name = parts[0].slice(0, eq).trim();
          if (!name) return;
          var gone = parts.slice(1).some(function (p) {
            p = p.trim().toLowerCase();
            if (p.indexOf('max-age=') === 0) return Number(p.slice(8)) <= 0;
            if (p.indexOf('expires=') === 0) { var t = Date.parse(p.slice(8)); return !isNaN(t) && t < Date.now(); }
            return false;
          });
          if (gone) delete jar[name]; else jar[name] = parts[0].slice(eq + 1).trim();
        },
      });
    } catch (e) { /* the browser keeps its own */ }
  }

  if (!hasHost) return;
  var lastTitle = null;
  function sendTitle() {
    var title = String(document.title || '');
    if (title === lastTitle) return;
    lastTitle = title;
    post({ type: 'aimeat_frame_title', title: title.slice(0, 200) });
  }
  function watchTitle() {
    sendTitle();
    try {
      new MutationObserver(sendTitle).observe(document.head || document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) { /* the title stays what it was */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchTitle);
  else watchTitle();
})();
