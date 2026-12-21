/**
 * @file src/static/sdk-libs/auth/app-sign-in.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app does not handle the visitor's password. When the node refuses sign-in and
 *   registration from an app's own address (auth.app_origin_sign_in_refuse, middleware/
 *   app-origin-sign-in.ts), the library refuses the same calls before they leave the page, with the
 *   node's code and the sentence an app author needs, and the sign-in dialog an app opens becomes the
 *   node's own window (AIMEAT.auth.signIn()). On the node's own pages, and on a node that does not
 *   refuse, every call is what it was.
 *
 *   WHY THE LIBRARY ASKS THE NODE. The library is served by the node, so a node that keeps the old
 *   behaviour (a store whose checkout still signs buyers in on its own page) keeps a library that does
 *   too, and a node that refuses gets a library that says why before a request is made.
 *
 *   WHAT IT WRAPS. loginWithPassword, loginWithKey, register and signInWithPasskey refuse with code APP_ORIGIN_SIGN_IN
 *   (status 403, as the node answers). showLoginModal opens signIn() instead of the in-page form. A
 *   sign-in dialog the library opens by itself on boot (an emailed link, a federated return) reaches the
 *   same wrapped calls, so it says the same thing.
 * @structure APP_SIGN_IN_REFUSED · appSignInRefusal() · guardAppSignIn(auth)
 * @usage import { guardAppSignIn } from './app-sign-in.js'; guardAppSignIn(auth);   (auth.js, once)
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-sdk-in-app-password-form-moves-to-the-signin-popup).
 */
import { isAppOrigin } from './app-origin.js';

/** Does this node refuse sign-in from an app's own address? From the auth prelude (routes/libs.ts). */
export const APP_SIGN_IN_REFUSED = !!(window.__AIMEAT_AUTH_CFG__ && window.__AIMEAT_AUTH_CFG__.appSignInRefused);

const MESSAGE = 'An app does not sign people in or create accounts itself, and this node refuses it from an app\'s own address. '
  + 'Call AIMEAT.auth.signIn() from a click (AIMEAT.auth.signIn({ register: true }) for a new account): the person signs in '
  + 'in the node\'s own window, and the app gets a scoped grant. On later visits AIMEAT.auth.login() restores it with no click.';

/**
 * The refusal for a sign-in call made here, or null when this page may make it: not an app's
 * address, or a node that does not refuse.
 * @returns {(Error & { code: string, status: number }) | null}
 */
export function appSignInRefusal() {
  if (!APP_SIGN_IN_REFUSED || !isAppOrigin()) return null;
  return Object.assign(new Error(MESSAGE), { code: 'APP_ORIGIN_SIGN_IN', status: 403 });
}

/**
 * Wrap the public sign-in calls of `auth` once. The same object is what the library's own dialog
 * calls, so it cannot go round the wrap.
 * @param {any} auth
 */
export function guardAppSignIn(auth) {
  if (!auth || auth.__appSignInGuarded) return;
  for (const name of ['loginWithPassword', 'loginWithKey', 'register', 'signInWithPasskey']) {
    const original = auth[name];
    if (typeof original !== 'function') continue;
    auth[name] = function (/** @type {any[]} */ ...args) {
      const refused = appSignInRefusal();
      if (refused) {
        console.error('[aimeat-auth] ' + name + '(): ' + refused.message);
        return Promise.reject(refused);
      }
      return original.apply(auth, args);
    };
  }
  const showModal = auth.showLoginModal;
  if (typeof showModal === 'function') {
    auth.showLoginModal = function (/** @type {any} */ opts) {
      if (appSignInRefusal()) { auth.signIn(opts); return; }
      return showModal.call(auth, opts);
    };
  }
  Object.defineProperty(auth, '__appSignInGuarded', { value: true });
}
