/**
 * @file auth/sign-in-notice.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a press on Sign In does in an app when the silent sign-in gave no session, so that
 *   it never ends with nothing on the screen (security review portion 30).
 *   - The node's sign-in window opens at the press. When the silent bridge gave no answer at all (the
 *     browser refused its frame, the network dropped it), the window opens without an app name and the
 *     node reads the app from the page's own address.
 *   - A window the browser stopped, and a sign-in that did not finish, show a bar with a button. That
 *     press opens the window again.
 *   - A page that can sign nobody in, and an app that asks for a permission the node does not have, say
 *     so in the bar.
 *   The words are a table here, as the login pill's are (pill-strings.js): an app page does not load
 *   the node's locale files.
 * @structure NOTICE_WORDS · hideNotice() · showNotice(kind, onOpen) · visibleGrant(answer, prompt, install)
 * @usage const grant = await visibleGrant(bridgeAnswer, 'create', (late) => _buildAppSession(...));
 * @version-history
 *   v1.1.0 — 2026-12-25 — The bar after a Log out that the node asks the person to confirm in its own window
 *     (security review portion 55).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { APEX_URL } from './config.js';
import { appLang } from './i18n.js';
import { requestConsentPopup } from './app-origin.js';
import { nodeUnreachable } from './last-identity.js';

export var NOTICE_WORDS = {
  en: {
    blocked: 'Your browser blocked the sign-in window.',
    failed: 'The sign-in did not finish.',
    address: 'You cannot sign in on this page. Open the app again from the App Catalog of {node}.',
    scope: 'You cannot sign in to this app. It asks for a permission that {node} does not have. Tell the maker of the app.',
    open: 'Open the window', again: 'Try again', close: 'Close',
    still: 'You are signed out of this app. You are still signed in to {node}.', leave: 'Sign out of {node}',
  },
  fi: {
    blocked: 'Selaimesi esti kirjautumisikkunan.',
    failed: 'Kirjautuminen jäi kesken.',
    address: 'Tällä sivulla ei voi kirjautua. Avaa sovellus uudelleen palvelimen {node} sovelluskatalogista.',
    scope: 'Tähän sovellukseen ei voi kirjautua. Se pyytää oikeutta, jota palvelimella {node} ei ole. Kerro siitä sovelluksen tekijälle.',
    open: 'Avaa ikkuna', again: 'Yritä uudelleen', close: 'Sulje',
    still: 'Olet kirjautunut ulos tästä sovelluksesta. Olet yhä kirjautuneena palvelimelle {node}.', leave: 'Kirjaudu ulos palvelimelta {node}',
  },
  es: {
    blocked: 'Tu navegador bloqueó la ventana de acceso.',
    failed: 'El inicio de sesión no terminó.',
    address: 'En esta página no se puede iniciar sesión. Abre la aplicación de nuevo desde el catálogo de aplicaciones de {node}.',
    scope: 'No se puede iniciar sesión en esta aplicación. Pide un permiso que {node} no tiene. Avisa a quien la hizo.',
    open: 'Abrir la ventana', again: 'Intentar de nuevo', close: 'Cerrar',
    still: 'Has cerrado la sesión en esta aplicación, pero sigue abierta en {node}.', leave: 'Cerrar sesión en {node}',
  },
};

/** The bar on the page now, or null. */
/** @type {any} */ var bar = null;

/** Take the bar off the page. */
export function hideNotice() {
  if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
  bar = null;
}

function button(text, loud, onPress) {
  var b = document.createElement('button');
  b.setAttribute('type', 'button');
  b.textContent = text;
  // The same button as the frame page's bar (src/static/app-frame.html): 40px, white on this red is 4.8:1.
  b.style.cssText = 'font:inherit;min-height:40px;padding:6px 16px;border-radius:9999px;cursor:pointer;color:#fff;border:1px solid '
    + (loud ? '#CC4034;background:#CC4034' : '#ffffff66;background:transparent');
  b.addEventListener('click', onPress);
  return b;
}

/**
 * Show one bar at the top of the page, in the reader's language. `onOpen` adds the button that opens
 * the sign-in window; the browser lets it open because it runs inside that press.
 * 'still' is the bar after a Log out that ended the app's own session and not the node's.
 * @param {'blocked'|'failed'|'address'|'scope'|'still'} kind
 * @param {() => void} [onOpen]
 */
export function showNotice(kind, onOpen) {
  hideNotice();
  var words = NOTICE_WORDS[appLang()] || NOTICE_WORDS.en;
  // Empty in a build with no node address: the sentence stays readable.
  var node = String(APEX_URL || '').replace(/^https?:\/\//, '').split('/')[0];
  var next = document.createElement('div');
  next.setAttribute('role', 'alert');
  next.setAttribute('data-aimeat-sign-in-notice', kind);
  next.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;display:flex;flex-wrap:wrap;gap:8px 12px;'
    + 'align-items:center;justify-content:center;padding:10px 16px;background:#14141c;color:#fff;'
    + 'font:500 14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.28)';
  var text = document.createElement('span');
  text.textContent = words[kind].replace('{node}', node);
  next.appendChild(text);
  var press = kind === 'failed' ? words.again : kind === 'still' ? words.leave.replace('{node}', node) : words.open;
  if (onOpen) next.appendChild(button(press, true, function () { hideNotice(); onOpen(); }));
  next.appendChild(button(words.close, false, hideNotice));
  (document.body || document.documentElement).appendChild(next);
  bar = next;
}

/** The bridge's answers that no sign-in window can change: this page is not an address the node signs an app in at. */
var NO_WINDOW = ['unknown_app', 'app_origin_disabled', 'bad_origin', 'no_frame_page'];

/**
 * After a press on Sign In: the grant the person gives in the node's window, or null.
 * `answer` is what the silent bridge said, or null when it said nothing. A sign-in the person finishes
 * later, from the bar's own button, goes to `install`.
 * @param {any} answer
 * @param {string|undefined} prompt  '' | 'create' | 'key'
 * @param {(grant: any) => void} install
 * @returns {Promise<any>}
 */
export async function visibleGrant(answer, prompt, install) {
  var r = answer || {};
  if (r.error === 'invalid_scope') { showNotice('scope'); return null; }
  if (NO_WINDOW.indexOf(r.error) >= 0) { showNotice('address'); return null; }
  hideNotice();
  // The token exchange reports app and own itself (a signed-out person's own app comes this way too).
  function named(grant) {
    return grant && grant.access_token ? Object.assign({}, grant, { app: grant.app || r.app || null, own: !!grant.own }) : null;
  }
  function ask() {
    var said = false;
    function tell(kind) {
      said = true;
      showNotice(kind, function () { ask().then(function (late) { if (late) install(late); }); });
    }
    return requestConsentPopup(r.app || '', r.scope, false, prompt, tell).then(function (grant) {
      // A closed window is the person's answer, unless there was no node to show them anything in it.
      if (!grant && !said) nodeUnreachable().then(function (down) { if (down && !bar) tell('failed'); });
      return named(grant);
    });
  }
  return ask();
}
