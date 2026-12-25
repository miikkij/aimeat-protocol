/**
 * @file auth/auth-error.js
 * @description What the sign-in dialog says when a sign-in came back refused. The emailed sign-in
 *   link (GET /v1/ghii/magic-link/open) and the Google, Entra and SAML callbacks redirect a refused
 *   sign-in to the front page with `?auth_error=<CODE>`, and until 2026-09-29 nothing read it: the
 *   person landed on the front page, signed out, with no word about why.
 *
 *   The answer is the sign-in dialog itself, with the reason in its error line, because the next
 *   step is in that dialog: ask for a new link, or sign in another way. The parameter is removed
 *   from the address so a reload does not repeat the message.
 *
 *   A sign-in that needs one more step comes back the same way, as `?auth_step=<step>`. The one step
 *   today is `second_factor`: an emailed sign-in link, or a first Google, Entra, Casdoor or SAML
 *   sign-in, on an account with two-step sign-in leaves a ticket, and the dialog opens on its code
 *   view (modal-totp.js, link mode).
 *   The second is `two_step_setup`: the operator requires two-step sign-in, the emailed link's account
 *   has no authenticator app, and the setup token comes in the fragment (modal-two-step.js).
 *   The third is `key_credentials`: a code key's first sign-in by a link or a provider, signed in, and
 *   its new sign-in details wait for this browser (modal-key-credentials.js).
 *   The fourth is `login_link`: an emailed sign-in link the node checked and did not spend, its token
 *   in the fragment, and the dialog asks for the press that spends it (modal-link-confirm.js).
 *   The fifth and sixth are a federated sign-in's (decision 2026-12-13, P5): `federated_start` on the
 *   person's home node, with `audience` and `back` in the query (modal-federated.js), and
 *   `federated_signin` back on the visited node, with the attestation in the fragment, which the
 *   session posts to POST /v1/ghii/login/federated.
 * @structure takeParam(name) · readAuthError() · readAuthStep() · readTwoStepToken() · readLoginLinkFragment() ·
 *   readFederatedStart() · localPath(back, fallback) · readFederatedFragment() · authErrorText(i, code) ·
 *   showAuthErrorIn(i, code)
 * @usage import { readAuthError, readAuthStep, showAuthErrorIn } from './auth-error.js';
 * @version-history
 *   v1.8.0 — 2026-12-25 — A return path that starts with two slashes once its dot parts are removed is
 *     refused, and readFederatedFragment() answers the sign-in's one-time state beside the path
 *     (security review portion 55).
 *   v1.7.1 — 2026-12-16 — A federated sign-in's `back` is kept only when the browser reads it as a
 *     path on this origin (localPath): `/\other.example` passed the old two-character check and sent
 *     the person to another site after the sign-in (CodeQL 1881, 1882).
 *   v1.7.0 — 2026-12-13 — readAuthStep() knows `federated_start` and `federated_signin`;
 *     readFederatedStart() and readFederatedFragment(); sentences for the federated sign-in's refusals.
 *   v1.6.0 — 2026-12-01 — readAuthStep() knows `login_link`, and readLoginLinkFragment() reads the
 *     checked link from the fragment.
 *   v1.5.0 — 2026-12-01 — showAuthErrorIn() writes the emailed-link step's line too: a dialog that
 *     opens on that step showed no reason for a refused link.
 *   v1.4.0 — 2026-11-08 — readAuthStep() knows `key_credentials` (secaudit2026nov08 round 14).
 *   v1.3.0 — 2026-11-02 — readAuthStep() knows `two_step_setup`, and readTwoStepToken() reads its token
 *     from the fragment (required two-step sign-in).
 *   v1.2.0 — 2026-10-24 — The SECOND_FACTOR_EXPIRED sentence says to sign in again, which fits every
 *     way the code step starts, not only a sign-in link (secaudit2026oct22, external-login-skips-second-factor).
 *   v1.1.0 — 2026-10-09 — readAuthStep() for `?auth_step=second_factor`, and the sentence for
 *     SECOND_FACTOR_EXPIRED (secaudit 2026-10-09, S1).
 *   v1.0.0 — 2026-09-29 — Initial.
 */

/** A query parameter's value, removed from the address so a reload does not repeat it. */
function takeParam(name) {
  var url;
  try { url = new URL(location.href); } catch { return null; }
  var value = url.searchParams.get(name);
  if (!value) return null;
  url.searchParams.delete(name);
  replaceAddress(url.pathname + url.search + url.hash);
  return value;
}

/** Rewrite the address without a reload. */
function replaceAddress(path) {
  try { history.replaceState(history.state, '', path); } catch { /* a sandboxed frame may refuse; the message still shows */ }
}

/** The refused sign-in's code from the address, removed from it; null when there is none. */
export function readAuthError() {
  var code = takeParam('auth_error');
  if (!code) return null;
  // A code is ours only in its own shape; anything else is shown as the general message.
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNKNOWN';
}

/** The sign-in step the server asks for, removed from the address; null for none or an unknown one. */
export function readAuthStep() {
  var step = takeParam('auth_step');
  return step === 'second_factor' || step === 'two_step_setup' || step === 'key_credentials' || step === 'login_link'
    || step === 'federated_start' || step === 'federated_signin' ? step : null;
}

/**
 * The node that asks this one to vouch for the person, and the path on it to return to
 * (`?audience=<node id>&back=<path>`), both removed from the address; null when the node id is not one.
 * @returns {{ audience: string, back: string } | null}
 */
export function readFederatedStart() {
  var audience = takeParam('audience') || '';
  var back = takeParam('back') || '';
  if (!/^(?=[a-z0-9-]{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)+$/.test(audience)) return null;
  return { audience: audience, back: localPath(back, '') };
}

/**
 * `back` as a path on this origin (path, query and fragment), or `fallback` when it is not one. The
 * address is read the way the browser reads it: a check of the first two characters admitted
 * `/\other.example`, which a browser reads as `//other.example`, another site (CodeQL
 * js/client-side-unvalidated-url-redirection 1881 and js/xss 1882). The answer is checked too: the
 * reading removes dot parts, so `/.//other.example` comes out as `//other.example`. The node's twin of
 * this rule is isSameOriginPath (src/utils/same-origin-path.ts).
 * @param {string} back
 * @param {string} fallback
 * @returns {string}
 */
export function localPath(back, fallback) {
  if (typeof back !== 'string' || back.charAt(0) !== '/' || !URL.canParse(back, location.origin)) return fallback;
  var url = new URL(back, location.origin);
  if (url.origin !== location.origin || url.pathname.slice(0, 2) === '//') return fallback;
  return url.pathname + url.search + url.hash;
}

/**
 * The return path without the one-time state the start route put on it (`fed_state`, the node's
 * middleware/federated-sign-in-state.ts), and that state, '' when there is none in its shape. The
 * rest of the path is left as it is written.
 * @param {string} back A path localPath() answered.
 * @returns {{ back: string, state: string }}
 */
function takeState(back) {
  var hashAt = back.indexOf('#');
  var head = hashAt < 0 ? back : back.slice(0, hashAt);
  var m = /([?&])fed_state=([^&]*)(&?)/.exec(head);
  if (!m) return { back: back, state: '' };
  var join = m[1] === '?' ? (m[3] ? '?' : '') : m[3];
  return {
    back: head.slice(0, m.index) + join + head.slice(m.index + m[0].length) + (hashAt < 0 ? '' : back.slice(hashAt)),
    state: /^[A-Za-z0-9_-]{16,64}$/.test(m[2]) ? m[2] : '',
  };
}

/**
 * The attestation a home node sent back (`#fed=<base64url text>&sig=<signature>&back=<path>`),
 * removed from the address; null when there is none. The fragment never reaches a server's log.
 * `state` is the one-time state of a sign-in this browser started, '' for one it did not.
 * @returns {{ attestation: string, signature: string, back: string, state: string } | null}
 */
export function readFederatedFragment() {
  if (!/^#fed=/.test(location.hash || '')) return null;
  var params = new URLSearchParams(location.hash.slice(1));
  replaceAddress(location.pathname + location.search);
  var fed = params.get('fed') || '';
  var sig = params.get('sig') || '';
  if (!/^[A-Za-z0-9_-]{16,12000}$/.test(fed) || !sig) return null;
  try {
    var b64 = fed.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var n = 0; n < bin.length; n++) bytes[n] = bin.charCodeAt(n);
    var returned = takeState(localPath(params.get('back') || '', '/'));
    return {
      attestation: new TextDecoder().decode(bytes),
      signature: sig,
      back: returned.back,
      state: returned.state,
    };
  } catch (e) {
    // A mangled address: no sign-in happens, and the console says why.
    console.warn('[aimeat-auth] The confirmation from the home AIMEAT in the address could not be read:', e && /** @type {any} */ (e).message);
    return null;
  }
}

/**
 * An emailed sign-in link the node checked and did not spend (GET /v1/ghii/magic-link/open):
 * `#login_link=<token>&back=<return address>`, removed from the address; null when there is none.
 * The press that spends it is modal-link-confirm.js.
 * @returns {{ token: string, back: string } | null}
 */
export function readLoginLinkFragment() {
  if (!/^#login_link=/.test(location.hash || '')) return null;
  // URLSearchParams decodes without throwing on a mangled address; the node checks `back` again.
  var params = new URLSearchParams(location.hash.slice(1));
  var token = params.get('login_link') || '';
  replaceAddress(location.pathname + location.search);
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) return null;
  return { token: token, back: params.get('back') || '' };
}

/**
 * The setup token of a required two-step enrolment from the address fragment (`#two_step=<token>`,
 * GET /v1/ghii/magic-link/open), removed from the address; null when there is none. The fragment is
 * never sent to a server, so the token stays out of logs and Referer headers.
 */
export function readTwoStepToken() {
  var m = /(?:^#|&)two_step=([A-Za-z0-9_-]{43})(?:&|$)/.exec(location.hash || '');
  if (!m) return null;
  replaceAddress(location.pathname + location.search);
  return m[1];
}

/** The sentence for a code, in the dialog's language. */
export function authErrorText(i, code) {
  i = i || {};
  if (code === 'INVALID_TOKEN') return i.authErrorUsedLink || 'This sign-in link has already been used or is not valid. Ask for a new one below, or sign in another way.';
  if (code === 'EXPIRED') return i.authErrorExpired || 'This sign-in link has expired. Ask for a new one below.';
  if (code === 'ACCOUNT_DISABLED') return i.authErrorDisabled || 'This account has been deactivated. Contact the administrator of this service.';
  if (code === 'SECOND_FACTOR_EXPIRED') return i.authErrorSecondFactorExpired || 'The time to enter the code has run out. Sign in again.';
  if (code === 'HOME_SIGN_IN_UNAVAILABLE') return i.authErrorHomeSignInUnavailable || 'Your own AIMEAT runs an older version that cannot sign you in here yet. Type your full address and the password of your own AIMEAT below, and this server asks your own AIMEAT to check them.';
  if (code === 'FEDERATION_AUTH_DISABLED' || code === 'FEDERATION_AUTH_NOT_ALLOWED' || code === 'FEDERATION_UNREACHABLE') return i.authErrorFederationClosed || 'This server does not accept sign-ins from your own AIMEAT. Sign in on your own AIMEAT instead.';
  if (code === 'ATTESTATION_USED' || code === 'ATTESTATION_EXPIRED') return i.authErrorAttestationUsed || 'The confirmation from your own AIMEAT was already used or has expired. Sign in again.';
  return i.authErrorGeneric || 'Sign-in did not go through. Try again, or choose another way to sign in.';
}

/**
 * Put the sentence in the open dialog's error lines: the password form's, and the emailed-link
 * step's (modal-login-link.js). A dialog that opens on the link step hides the password form, and
 * the reason with it, so a refused link looked like a dialog that asked for the address again with
 * no word about why.
 */
export function showAuthErrorIn(i, code) {
  var text = authErrorText(i, code);
  ['aimeat-error', 'aimeat-ll-refused'].forEach(function (id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.style.display = 'block';
  });
}
