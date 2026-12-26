/**
 * @file offline.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The offline page's script, external because the node CSP refuses inline script.
 *   Picks the language (localStorage 'aimeat-lang' → navigator.language → en), fills the page
 *   texts, and writes notes into the intake queue that the chat drains when the connection is
 *   back. The queue contract lives in /js/intake.js; the small writer copy below exists because
 *   this page must run with the network gone, where a module import is one request too many —
 *   sw.js pre-caches exactly this file and offline.html, nothing else.
 * @structure language table → text fill → IndexedDB writer → save/retry/online handlers
 * @usage <script src="/offline.js"></script> (from /offline.html only)
 * @version-history
 *   v1.1.0 — 2026-12-26 — A note names its writer, and the count is of the person's own (security review portion
 *     82; Jouni, 2026-12-26).
 *   v1.0.1 — 2026-12-23 — Clearer words for the lead text and the saved line, in the three languages.
 *   v1.0.0 — 2026-08-16 — Initial: offline notice + note box feeding the intake queue.
 */
(function () {
  var STRINGS = {
    en: {
      title: 'No connection',
      lead: 'AIMEAT.IO works online, and there is no connection right now. You can still write a note. It moves to your chat when the connection returns.',
      placeholder: 'Write here…',
      save: 'Queue it',
      retry: 'Try again',
      saved: 'Saved. It moves to your chat when the connection returns.',
      queued: 'Queued: ',
      empty: 'Nothing to save yet.',
    },
    fi: {
      title: 'Ei yhteyttä',
      lead: 'AIMEAT.IO toimii verkossa, eikä yhteyttä juuri nyt ole. Voit silti kirjoittaa viestin. Se siirtyy chattiisi, kun yhteys palaa.',
      placeholder: 'Kirjoita tähän…',
      save: 'Laita jonoon',
      retry: 'Yritä uudelleen',
      saved: 'Viesti on tallennettu. Se siirtyy chattiisi, kun yhteys palaa.',
      queued: 'Jonossa: ',
      empty: 'Ei vielä mitään tallennettavaa.',
    },
    es: {
      title: 'Sin conexión',
      lead: 'AIMEAT.IO funciona en línea y ahora mismo no hay conexión. Aun así puedes escribir una nota. Pasará a tu chat cuando vuelva la conexión.',
      placeholder: 'Escribe aquí…',
      save: 'Poner en cola',
      retry: 'Reintentar',
      saved: 'Guardado. Pasará a tu chat cuando vuelva la conexión.',
      queued: 'En cola: ',
      empty: 'Todavía no hay nada que guardar.',
    },
  };
  var lang = (function () {
    try {
      var stored = localStorage.getItem('aimeat-lang');
      if (stored && STRINGS[stored]) return stored;
      var nav = (navigator.language || '').slice(0, 2);
      return STRINGS[nav] ? nav : 'en';
     
    } catch (err) {
      void err;
      return 'en';
    }
  })();
  var T = STRINGS[lang];
  var note = /** @type {HTMLTextAreaElement} */ (document.getElementById('note'));
  document.documentElement.lang = lang;
  document.getElementById('t-title').textContent = T.title;
  document.getElementById('t-lead').textContent = T.lead;
  note.placeholder = T.placeholder;
  document.getElementById('save').textContent = T.save;
  document.getElementById('retry').textContent = T.retry;

  // The intake queue's writer half — the contract lives in /js/intake.js, which this offline
  // document cannot import. Same db, same store, same item shape.
  function withStore(mode, run) {
    return new Promise(function (resolve, reject) {
      var open = indexedDB.open('aimeat-intake', 1);
      open.onupgradeneeded = function () {
        if (!open.result.objectStoreNames.contains('items')) {
          open.result.createObjectStore('items', { autoIncrement: true });
        }
      };
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var tx = open.result.transaction('items', mode);
        var out = run(tx.objectStore('items'));
        tx.oncomplete = function () { resolve(out && out.result); };
        tx.onerror = function () { reject(tx.error); };
      };
    });
  }

  // Whose browser this is: the stored session, else the last person who signed in here, '' for nobody.
  // The same reading as storedPerson() in /js/leave-browser.js, which this document cannot import.
  function writer() {
    var keys = ['aimeat_session', 'aimeat_last_identity'];
    for (var i = 0; i < keys.length; i++) {
      try {
        var s = JSON.parse(localStorage.getItem(keys[i]) || 'null');
        if (s && (s.ghii || s.owner)) return s.ghii || s.owner + '@unknown';
      } catch (err) { console.warn('[aimeat] a stored sign-in record could not be read:', err); }
    }
    return '';
  }

  // How many notes wait for this person. One without a writer (`by`) counts too: it goes to the person
  // who signs in next. Another person's note is not counted, because it is not shown to anybody else.
  var statusEl = document.getElementById('status');
  function showCount() {
    var by = writer();
    withStore('readonly', function (store) { return store.getAll(); })
      .then(function (items) {
        var n = (items || []).filter(function (item) { return !item.by || item.by === by; }).length;
        if (n > 0) statusEl.textContent = T.queued + n;
      })
      .catch(function (err) { void err; });
  }
  showCount();

  document.getElementById('save').addEventListener('click', function () {
    var text = note.value.trim();
    if (!text) { statusEl.textContent = T.empty; return; }
    var item = { at: new Date().toISOString(), source: 'offline', text: text };
    var by = writer();
    if (by) item.by = by;
    withStore('readwrite', function (store) {
      return store.add(item);
    }).then(function () {
      note.value = '';
      statusEl.textContent = T.saved;
      setTimeout(showCount, 1200);
     
    }).catch(function (err) {
      void err;
      statusEl.textContent = T.empty;
    });
  });

  document.getElementById('retry').addEventListener('click', function () { location.reload(); });
  // The moment the browser says the network is back, go — to the chat, which drains the queue.
  window.addEventListener('online', function () { location.replace('/v1/chat'); });
})();
