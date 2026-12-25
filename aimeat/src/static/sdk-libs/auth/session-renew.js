/**
 * @file auth/session-renew.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Asks the node for a session's next access token and answers with it. It changes no
 *   session: session.js compares the person and decides what becomes of the token. The four ways are
 *   the ones session.refresh() had: the silent bridge for an app, no renewal for a visitor from
 *   another node, the signing key for an agent, the httpOnly cookie for an account.
 *   An error carries `status` and `code` when the node itself ended the session (refresh-failure.js
 *   sessionRefused); an error without them is no answer, and the session stays.
 * @structure freshToken(session) → { token, displayName? }
 * @usage const fresh = await freshToken(session);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved out of session.js createSession().refresh, with the bridge's refusals
 *     told apart from no answer (security review portion 55).
 */
import { loadKey, sign, isExpired } from './crypto.js';
import { NODE_URL } from './config.js';
import { api } from './http.js';
import { silentAppToken } from './app-origin.js';
import { noteConsentAsk } from './consent-ask.js';
import { refreshFailure } from './refresh-failure.js';
import { onNodeSite } from './sign-out-device.js';

/**
 * The error of a bridge that gave no token. The node ended the session when it says that nobody is
 * signed in, or that the person's grant for this app is gone. On an address outside the node's own
 * site the browser does not send the sign-in cookie to the bridge, so "nobody is signed in" is no
 * answer there and the session lasts as long as its token. Any other refusal (an updated app that
 * asks for more, an app that is hidden) lets the token run out too.
 * @param {any} said the bridge's answer, or null
 * @param {{ jwt: string }} session
 */
function bridgeFailure(said, session) {
  const err = /** @type {Error & { status?: number, code?: string }} */ (new Error('App session expired — the owner is not logged in on the node.'));
  const why = said && said.ok === false ? said.error : '';
  if (!why || why === 'failed' || why === 'bad_caller' || why === 'no_frame_page') return err;
  const over = (why === 'login_required' && onNodeSite()) || (why === 'consent_required' && !said.reason);
  if (over || isExpired(session.jwt)) { err.status = 401; err.code = why; }
  return err;
}

/** An app's session: the silent bridge mints the next token (the apex cookie is not reachable here). */
async function fromBridge(session) {
  const said = await silentAppToken();
  if (said && said.access_token) return { token: said.access_token, displayName: said.display_name || undefined };
  noteConsentAsk(said);
  throw bridgeFailure(said, session);
}

/** An agent's session: the legacy renewal signed with its key. */
async function fromAgentKey(session) {
  const key = session._cryptoKey || await loadKey('agent_key');
  if (!key) throw new Error('Cannot refresh — no signing key found in IndexedDB');
  const timestamp = new Date().toISOString();
  const signature = await sign(key, session.gaii + timestamp);
  const answer = await api('/v1/auth/token', {
    method: 'POST',
    body: JSON.stringify({ gaii: session.gaii, timestamp, signature }),
  });
  return { token: answer.data.token };
}

/** An account's session: the httpOnly refresh cookie, which the node rotates. */
async function fromCookie() {
  const resp = await fetch(NODE_URL + '/v1/auth/refresh', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-AIMEAT-Refresh': '1' },
  });
  let body = null;
  let unreadable = null;
  // An answer with no JSON body (a proxy's error page) is a failed refresh; the throw below
  // says so and carries the parse error as its cause.
  try { body = await resp.json(); } catch (e) { unreadable = e; }
  if (!resp.ok || !body || body.ok === false) throw refreshFailure(resp, body, unreadable);
  return { token: body.data.token, displayName: typeof body.data.display_name === 'string' ? body.data.display_name : undefined };
}

/**
 * The session's next access token, with the display name when the node answers one.
 * @param {any} session
 * @returns {Promise<{ token: string, displayName?: string }>}
 */
export async function freshToken(session) {
  if (session._appOrigin) return fromBridge(session);
  // A visitor's session cannot be renewed yet: it ends when its token does.
  if (session.federated) {
    const err = new Error('Federated session expired. Please log in again.');
    throw isExpired(session.jwt) ? Object.assign(err, { status: 401, code: 'FEDERATED_SESSION_EXPIRED' }) : err;
  }
  return session.gaii ? fromAgentKey(session) : fromCookie();
}
