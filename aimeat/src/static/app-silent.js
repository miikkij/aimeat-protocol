/**
 * @file src/static/app-silent.js
 * @description Silent SSO bridge (apex origin). Loaded by app-silent.html inside a hidden iframe
 *   that a published app (on its own `<sub>.apps.<domain>` origin) embeds. Because the iframe runs
 *   on the apex — same site as the app — the host-only session cookie reaches it first-party, so it
 *   can ask the apex for a SCOPED grant token for the embedding app and postMessage it back.
 *   The embedding app origin is taken from `location.ancestorOrigins` (the trusted parent origin),
 *   and the token is posted ONLY to that exact origin — never broadcast.
 * @usage Served at /app-silent.js; referenced by /app-silent.html.
 * @version-history
 *   v1.3.0 — 2026-12-24 — The logout mode also ends this browser's push notifications for the account
 *     (app-frame-core.js signOutOfNode; security review, item 32.1).
 *   v1.2.0 — 2026-12-22 — The page says it runs ('aimeat_app_bridge') before it asks the node.
 *   v1.0.0 — 2026-06-20 — Initial (H-2 seamless secure app SSO).
 *   v1.1.0 — 2026-07-07 — Add `?mode=logout`: end the shared apex session first-party so a keyholder's
 *     EXIT in any family app logs them out everywhere (apps cannot revoke the apex session cross-origin).
 */
(function () {
  // The real embedding app origin. ancestorOrigins is the trustworthy source (Chrome/Safari);
  // document.referrer is the Firefox fallback. We post the result ONLY to this origin.
  var appOrigin = '';
  try { if (location.ancestorOrigins && location.ancestorOrigins.length) appOrigin = location.ancestorOrigins[0]; } catch (e) { /* ignore */ }
  if (!appOrigin && document.referrer) { try { appOrigin = new URL(document.referrer).origin; } catch (e) { /* ignore */ } }
  if (!appOrigin) return; // cannot determine the parent → do nothing (never leak a token)
  // Say that this page runs, before anything is asked: a frame the browser refused never says it, so
  // the app stops waiting for an answer that cannot come (sdk-libs/auth/app-origin.js askBridge).
  try { window.parent.postMessage({ type: 'aimeat_app_bridge' }, appOrigin); }
  catch (e) { console.warn('[aimeat] the sign-in page could not answer the app:', e && e.message); }

  var params = new URLSearchParams(location.search);

  // Logout bridge: the app cannot end the apex session itself (a credentialed cross-origin call to
  // the apex is CORS-blocked), so it frames us in `?mode=logout` and we revoke the host-only session
  // cookie same-origin. This ends the ONE apex session that every family app bridges → true EXIT.
  if (params.get('mode') === 'logout') {
    var postLogout = function (result) {
      try { window.parent.postMessage({ type: 'aimeat_app_logout', result: result }, appOrigin); } catch (e) { /* ignore */ }
    };
    // The sign-out the isolated frame's page makes too: it also ends this browser's push notifications.
    // When that module cannot be loaded, the session ends all the same.
    import('/app-frame-core.js')
      .then(function (core) { return core.signOutOfNode(); })
      .catch(function (e) {
        console.warn('[aimeat] signing out without this browser\'s notifications:', e && e.message);
        return fetch('/v1/auth/revoke', { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' } });
      })
      .then(function () { postLogout({ ok: true }); })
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
})();
