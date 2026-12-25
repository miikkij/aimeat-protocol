/**
 * @file src/static/app-silent.js
 * @description Silent SSO bridge (apex origin). Loaded by app-silent.html inside a hidden iframe
 *   that a published app (on its own `<sub>.apps.<domain>` origin) embeds. Because the iframe runs
 *   on the apex — same site as the app — the host-only session cookie reaches it first-party, so it
 *   can ask the apex for a SCOPED grant token for the embedding app and postMessage it back.
 *   The embedding app origin is taken from `location.ancestorOrigins` (the trusted parent origin),
 *   and the token is posted ONLY to that exact origin — never broadcast.
 *
 *   With `?mode=logout` it ends the browser's session on the node. Any page of the app address families
 *   may frame it, so the app that asks shows the token it holds ('aimeat_app_logout_proof') and the node
 *   ends the session only when the same person is signed in to that app (services/app/sign-out-proof.ts).
 *   When the node says no, the app gets `error: 'confirm'` and offers this same page in a window of its
 *   own, where the person presses the button (signOutPage). That page never shows inside a frame.
 * @usage Served at /app-silent.js; referenced by /app-silent.html.
 * @version-history
 *   v1.4.0 — 2026-12-25 — The logout mode ends the session only for an app this person is signed in to, and
 *     opened in a window it asks the person (F-04c681c119; security review portion 55).
 *   v1.3.0 — 2026-12-24 — The logout mode also ends this browser's push notifications for the account
 *     (app-frame-core.js signOutOfNode; security review, item 32.1).
 *   v1.2.0 — 2026-12-22 — The page says it runs ('aimeat_app_bridge') before it asks the node.
 *   v1.0.0 — 2026-06-20 — Initial (H-2 seamless secure app SSO).
 *   v1.1.0 — 2026-07-07 — Add `?mode=logout`: end the shared apex session first-party so a keyholder's
 *     EXIT in any family app logs them out everywhere (apps cannot revoke the apex session cross-origin).
 */
(function () {
  var params = new URLSearchParams(location.search);

  // Opened in a window, not framed: the person decides here, with a press.
  if (window.parent === window) {
    if (params.get('mode') === 'logout') signOutPage();
    return;
  }

  // The real embedding app origin. ancestorOrigins is the trustworthy source (Chrome/Safari);
  // document.referrer is the Firefox fallback. We post the result ONLY to this origin.
  var appOrigin = '';
  try { if (location.ancestorOrigins && location.ancestorOrigins.length) appOrigin = location.ancestorOrigins[0]; } catch (e) { /* ignore */ }
  if (!appOrigin && document.referrer) { try { appOrigin = new URL(document.referrer).origin; } catch (e) { /* ignore */ } }
  if (!appOrigin) return; // cannot determine the parent → do nothing (never leak a token)
  // Heard before the app is told that this page runs, because the app answers that message with it.
  var proof = params.get('mode') === 'logout' ? tokenOfApp() : null;
  // Say that this page runs, before anything is asked: a frame the browser refused never says it, so
  // the app stops waiting for an answer that cannot come (sdk-libs/auth/app-origin.js askBridge).
  try { window.parent.postMessage({ type: 'aimeat_app_bridge' }, appOrigin); }
  catch (e) { console.warn('[aimeat] the sign-in page could not answer the app:', e && e.message); }

  // Logout bridge: the app cannot end the apex session itself (a credentialed cross-origin call to
  // the apex is CORS-blocked), so it frames us in `?mode=logout` and we revoke the host-only session
  // cookie same-origin. This ends the ONE apex session that every family app bridges → true EXIT.
  if (proof) {
    var postLogout = function (result) {
      try { window.parent.postMessage({ type: 'aimeat_app_logout', result: result }, appOrigin); } catch (e) { /* ignore */ }
    };
    proof.then(function (token) {
      // No token is an app nobody is signed in to, or a sign-in library from before this rule.
      return token ? signOut({ origin: appOrigin, token: token }) : { ok: false, error: 'confirm' };
    })
      .then(postLogout)
      .catch(function () { postLogout({ ok: false }); });
    return;
  }

  var scope = params.get('scope') || '';
  var post = function (result) {
    try { window.parent.postMessage({ type: 'aimeat_app_login', result: result }, appOrigin); } catch (e) { /* ignore */ }
  };

  // Same-origin (apex) credentialed call — the host-only cookie (Path=/v1/auth) is sent here.
  fetch('/v1/auth/app-grant-silent?origin=' + encodeURIComponent(appOrigin) + '&scope=' + encodeURIComponent(scope),
    { credentials: 'include', cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (j) { post((j && j.data) ? j.data : { ok: false, error: 'failed' }); })
    .catch(function () { post({ ok: false, error: 'failed' }); });

  /** The token the embedding app holds, from that app's own window and address only; '' after two seconds. */
  function tokenOfApp() {
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { done(''); }, 2000);
      function done(token) { clearTimeout(timer); window.removeEventListener('message', onMsg); resolve(token); }
      function onMsg(e) {
        if (e.source !== window.parent || e.origin !== appOrigin) return;
        var d = e.data || {};
        if (d.type === 'aimeat_app_logout_proof') done(typeof d.token === 'string' ? d.token : '');
      }
      window.addEventListener('message', onMsg);
    });
  }

  /**
   * The sign-out the isolated frame's page makes too: it also ends this browser's push notifications.
   * When that module cannot be loaded, the session ends all the same, by the same rule.
   */
  function signOut(forApp) {
    return import('/app-frame-core.js').then(
      function (core) { return core.signOutOfNode({ forApp: forApp }); },
      function (e) {
        console.warn('[aimeat] signing out without this browser\'s notifications:', e && e.message);
        return fetch('/v1/auth/revoke', { method: 'POST', credentials: 'include', cache: 'no-store',
          headers: { 'Content-Type': 'application/json' }, body: forApp ? JSON.stringify({ for_app: forApp }) : undefined })
          .then(function (r) { return r.json(); })
          .then(function (j) { return j && j.ok && !(j.data && j.data.revoked === false) ? { ok: true } : { ok: false, error: j && j.ok ? 'confirm' : 'failed' }; });
      });
  }

  /** The page in a window of its own: one question, one button, and what happened after the press. */
  function signOutPage() {
    var WORDS = {
      en: { title: 'Sign out', ask: 'Sign out of {node} in this browser? An app you have open stays signed in until you reload or close it.', press: 'Sign out',
        done: 'You are signed out of {node}. You can close this window.', failed: 'The sign-out did not finish. Check your connection and try again.' },
      fi: { title: 'Kirjaudu ulos', ask: 'Haluatko kirjautua ulos palvelimelta {node} tässä selaimessa? Sovellus, joka on nyt auki, pysyy kirjautuneena, kunnes lataat sen uudelleen tai suljet sen.', press: 'Kirjaudu ulos',
        done: 'Olet kirjautunut ulos palvelimelta {node}. Voit sulkea tämän ikkunan.', failed: 'Uloskirjautuminen ei onnistunut. Tarkista verkkoyhteys ja yritä uudelleen.' },
      es: { title: 'Cerrar sesión', ask: '¿Quieres cerrar la sesión de {node} en este navegador? Una aplicación que tienes abierta mantiene su sesión hasta que la recargues o la cierres.', press: 'Cerrar sesión',
        done: 'Has cerrado la sesión de {node}. Ya puedes cerrar esta ventana.', failed: 'No se pudo cerrar la sesión. Comprueba la conexión e inténtalo de nuevo.' },
    };
    var stored = '', dark = false;
    try {
      stored = localStorage.getItem('aimeat-lang') || '';
      var theme = localStorage.getItem('aimeat-theme');
      dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch (e) {
      // Storage is blocked: light, and the browser's language.
      console.warn('[aimeat] the language and the theme could not be read:', e && e.message);
    }
    var lang = [params.get('lang'), stored, String(navigator.language || '').slice(0, 2).toLowerCase()]
      .filter(function (l) { return l && Object.prototype.hasOwnProperty.call(WORDS, l); })[0] || 'en';
    var words = WORDS[lang];
    var say = function (text) { return text.split('{node}').join(location.host); };
    document.documentElement.lang = lang;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.title = words.title + ' · ' + location.host;
    // The site's own sheets, asked for here only: a framed bridge shows nothing.
    ['/lib/aimeat-theme.css', '/css/theme.css', '/css/components/page-base.css', '/css/components/button.css', '/css/static-page.css'].forEach(function (href) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      document.head.appendChild(link);
    });
    var main = document.createElement('main');
    main.className = 'sp-wrap';
    var grid = document.createElement('div');
    grid.className = 'sp-grid';
    var part = document.createElement('div');
    part.className = 'sp-body sp-main';
    var title = document.createElement('h1');
    title.className = 'sp-title';
    title.textContent = words.title;
    var text = document.createElement('p');
    text.setAttribute('role', 'status');
    text.textContent = say(words.ask);
    var row = document.createElement('div');
    var press = document.createElement('button');
    press.type = 'button';
    press.className = 'btn-primary';
    press.textContent = words.press;
    press.addEventListener('click', function () {
      press.disabled = true;
      signOut().catch(function (e) {
        console.warn('[aimeat] the sign-out did not reach the node:', e && e.message);
        return { ok: false };
      }).then(function (r) {
        text.textContent = say(r && r.ok ? words.done : words.failed);
        if (r && r.ok) row.remove(); else press.disabled = false;
      });
    });
    row.appendChild(press);
    [title, text, row].forEach(function (el) { part.appendChild(el); });
    grid.appendChild(part);
    main.appendChild(grid);
    document.body.appendChild(main);
  }
})();
