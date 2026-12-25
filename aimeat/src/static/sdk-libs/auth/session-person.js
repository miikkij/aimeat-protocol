/**
 * @file auth/session-person.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose session a token is, and the two reasons an answer is not taken into a session:
 *   it names another person (ACCOUNT_CHANGED), or somebody signed out while it was on its way
 *   (SIGNED_OUT). session.js asks here at every place where a token is replaced.
 * @structure personOf(jwt) · samePerson(session, jwt) · accountChanged() · signedOutMeanwhile() ·
 *   ACCOUNT_CHANGED · SIGNED_OUT
 * @usage import { samePerson, accountChanged } from './session-person.js';
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { parseJwt } from './crypto.js';

/** The error code of a request that was not sent, because another person is signed in now. */
export const ACCOUNT_CHANGED = 'ACCOUNT_CHANGED';
/** The error code of an answer that arrived after the sign-out. */
export const SIGNED_OUT = 'SIGNED_OUT';

/**
 * The account a token names: a bare name for an account of this node, a full address for a visitor
 * from another node. Empty for a token that cannot be read.
 * @param {string|null|undefined} jwt
 * @returns {string}
 */
export function personOf(jwt) {
  const claims = jwt ? parseJwt(jwt) : null;
  return claims ? String(claims.owner || claims.sub || '') : '';
}

/**
 * Whether `jwt` is a token of the person `session` belongs to. A visitor and an account of this node
 * can share a name, so a bare name never matches a visitor's session. A token that cannot be read
 * names nobody and is not a reason to end a session.
 * @param {{ owner?: string|null, ghii?: string|null, federated?: boolean }} session
 * @param {string|null|undefined} jwt
 * @returns {boolean}
 */
export function samePerson(session, jwt) {
  const who = personOf(jwt);
  if (!who || !(session.owner || session.ghii)) return true;
  const full = who.indexOf('@') >= 0;
  if (session.federated) {
    const visitor = ((parseJwt(/** @type {string} */ (jwt)) || {}).roles || []).indexOf('federated') >= 0;
    return who === session.ghii || ((full || visitor) && who === session.owner);
  }
  return who === session.owner || (full && who === session.ghii);
}

/** @param {string} code @param {string} message */
function coded(code, message) {
  return Object.assign(new Error(message), { code: code });
}

/** The request waited for a new token, and the token is another person's: the request is not sent. */
export function accountChanged() {
  return coded(ACCOUNT_CHANGED, 'Another person is signed in now, so this request was not sent. Read the page again and repeat the action.');
}

/** The answer came after the sign-out: nothing of it is kept. */
export function signedOutMeanwhile() {
  return coded(SIGNED_OUT, 'You signed out before the answer arrived. Sign in again.');
}
