/**
 * @file connection-done.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The script of connection-done.html, external because the node's CSP refuses an inline
 *   script without a nonce and that page is a static file: the inline one never ran, so the page
 *   neither announced the connection nor closed itself. Fills the page in the visitor's language
 *   (the cookie 'aimeat-lang', then the browser's, then English), announces the finished
 *   connection on the BroadcastChannel 'aimeat-connect', and tries to close the window.
 * @structure language table → text fill → announcement → close
 * @usage <script src="/connection-done.js"></script> (from /connection-done.html only)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial: moved out of connection-done.html, with Finnish and Spanish.
 */
(function () {
  var STRINGS = {
    en: { title: 'Account connected', done: 'Account connected. You can close this window.' },
    fi: { title: 'Tili yhdistetty', done: 'Tili on yhdistetty. Voit sulkea tämän ikkunan.' },
    es: { title: 'Cuenta conectada', done: 'La cuenta está conectada. Puedes cerrar esta ventana.' },
  };
  var lang = (function () {
    var nav = (navigator.language || '').slice(0, 2).toLowerCase();
    // The language picker writes its choice to this cookie as well as to localStorage (js/utils.js).
    var stored = (document.cookie.match(/(?:^|;\s*)aimeat-lang=([a-z]{2})(?:;|$)/) || [])[1];
    if (stored && STRINGS[stored]) return stored;
    return STRINGS[nav] ? nav : 'en';
  })();
  var T = STRINGS[lang];
  document.documentElement.lang = lang;
  document.title = T.title;
  document.getElementById('msg').textContent = T.done;

  try {
    var ch = new BroadcastChannel('aimeat-connect');
    ch.postMessage({ type: 'connected' });
    ch.close();
  } catch (err) {
    // Reported rather than swallowed: without this message the opener waits for the node's live
    // `connections` event instead, and an operator should be able to tell the two paths apart.
    console.warn('[aimeat-connect] could not announce over BroadcastChannel', err);
  }
  // Attempted, not assumed. A window the script did not open cannot close itself in most browsers,
  // which is what happens when someone reaches this URL directly, and a blank page would then read
  // as a failure when the connection has in fact already succeeded.
  try { window.close(); } catch (err) {
    document.getElementById('msg').textContent = T.done + ' (' + err.message + ')';
  }
})();
