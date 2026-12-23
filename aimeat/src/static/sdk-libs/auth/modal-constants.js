/**
 * @file src/static/sdk-libs/auth/modal-constants.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sign-in dialog's two identifier rules. Moved out of modal.js unchanged when it
 *   passed 800 lines (max-file-lines), a pure extraction; its two marks live in modal-styles.js.
 *   Since 2026-11-02 also the two pieces of the password sign-in policy the dialog shows: the refusal
 *   text and the operators-only line (auth.password_sign_in).
 * @structure EMAIL_RE · OWNER_NAME_RE · passwordRefusalText(i, fallback) · foreignAddressText(i, address, e) · operatorsOnlyNoteHtml(i, passkeyShown) · usageWatchNoteHtml(i, lang)
 * @usage import { EMAIL_RE, OWNER_NAME_RE } from './modal-constants.js';
 * @version-history
 *   v1.3.1 — 2026-12-23 — The usage watch line's link opens the Spanish privacy notice for a Spanish reader.
 *   v1.3.0 — 2026-12-17 — usageWatchNoteHtml: the line where an account is made while the node runs the
 *     usage watch, with the link to the privacy notice's section 10.1.
 *   v1.2.0 — 2026-11-10 — foreignAddressText: another node's full address gets a sentence that says
 *     what to type instead of "Cannot reach home node".
 *   v1.1.0 — 2026-11-02 — passwordRefusalText and operatorsOnlyNoteHtml (the operator's sign-in policy).
 *   v1.0.0 — 2026-10-31 — Moved out of modal.js unchanged (max-file-lines).
 */
import { NODE_URL, PASSWORD_SIGN_IN, USAGE_WATCH } from './config.js';
import { escHtml } from './theme.js';

/** An identifier is an email when it carries a dot-bearing domain. A GHII (`alice@node-id`) never
 *  does, so this separates the two without asking the person which one they typed. */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The server's owner-name rule (OWNER_RE in src/utils/gaii.ts): lowercase letters, digits and
 *  hyphens, a letter or digit at both ends, 3 to 64 characters. Mirrored here so the field can say
 *  what it wants while the person types instead of in a refusal afterwards. */
export const OWNER_NAME_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/**
 * The refusal of a password under the node's password sign-in policy (PASSWORD_SIGN_IN_OFF), in the
 * dialog's language. Under `operators` it says the password is the operators' way in, which the line
 * above the form also says; under `off` that the server takes no password. `fallback` is the node's
 * own sentence, for a string the dictionary lacks.
 * @param {Record<string, string>} i @param {string} fallback
 */
export function passwordRefusalText(i, fallback) {
  if (PASSWORD_SIGN_IN === 'operators') return i.passwordOperatorsRefused || fallback;
  return i.passwordSignInOff || fallback;
}

/**
 * The line that says password sign-in is the operators' own, under `operators` only. A place of its
 * own: when the passkey button stands above, the dialog's divider separates the two ways in, and the
 * line has a field's spacing to the username below.
 * @param {Record<string, string>} i @param {boolean} passkeyShown
 */
/**
 * The answer to a full AIMEAT address (`name@node-id`) of ANOTHER node that this node cannot sign in
 * with: it has no route to that node, or takes no sign-in from it. A password manager fills such an
 * address in from the person's own node on the parent domain, and the node's own sentence ("Cannot
 * reach home node …") gave the person nothing to do. Returns null for every other refusal, so a home
 * node that did not answer (502/504) keeps its own words.
 * @param {Record<string, string>} i Modal strings.
 * @param {string} address The address as typed.
 * @param {{ code?: string, status?: number }} e The refused sign-in.
 * @returns {string | null}
 */
export function foreignAddressText(i, address, e) {
  var noRoute = e.code === 'FEDERATION_UNREACHABLE' && e.status === 400;
  if (!noRoute && e.code !== 'FEDERATION_AUTH_DISABLED' && e.code !== 'FEDERATION_AUTH_NOT_ALLOWED') return null;
  var name = address.substring(0, address.indexOf('@'));
  return String(i.errForeignAddress || '{address} is an account on another AIMEAT. This server has its own accounts, so you cannot sign in here with it. Write your username on this server (perhaps {name}) or your email address.')
    .replace('{address}', address).replace('{name}', name);
}

/**
 * The line the dialog shows where an account is made while the node runs the usage watch: what it
 * does, in one sentence, and the link to the privacy notice's section about it (G1). Empty otherwise.
 */
export function usageWatchNoteHtml(i, lang) {
  if (!USAGE_WATCH) return '';
  const page = NODE_URL + '/v1/privacy' + (lang === 'fi' || lang === 'es' ? '/' + lang : '') + '#usage-watch';
  return '<p class="aimeat-hint">' + escHtml(i.usageWatchNote || 'This server watches how it is used, to find attacks and harmful use.') + ' '
    + '<a href="' + escHtml(page) + '" target="_blank" rel="noopener">' + escHtml(i.usageWatchLink || 'What it records and why') + '</a></p>';
}

export function operatorsOnlyNoteHtml(i, passkeyShown) {
  if (PASSWORD_SIGN_IN !== 'operators') return '';
  return (passkeyShown ? '<div class="aimeat-or"><span></span><b>' + escHtml(i.orLabel || 'OR') + '</b><span></span></div>' : '')
    + '<div class="aimeat-field"><p class="aimeat-sub-desc">' + escHtml(i.passwordOperatorsOnly || 'Password sign-in is only for the operators of this server.') + '</p></div>';
}
