/**
 * @file auth/parent-session.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The session an embedding page hands to a sandboxed app (AIMEAT.auth.requestParentAuth):
 *   an object with .jwt and .fetch() that renews nothing, because the page around it holds the sign-in.
 * @structure parentSession(timeoutMs) → session | null
 * @usage const session = await parentSession(3000);
 * @version-history
 *   v1.0.1 — 2026-12-25 — fetch() refuses a path with a `.` or `..` part and one that names another host.
 *   v1.0.0 — 2026-12-25 — Moved out of session.js unchanged (security review portion 55; 800-line limit).
 */
import { parseJwt, isExpired } from './crypto.js';
import { NODE_URL } from './config.js';
import { sessionHeaders, sentOptions } from './http.js';
import { nodeAddress } from '../_core/node-path.js';
import { parentAuth } from './app-frame.js';
import { notifyLink } from './notify-link.js';

/**
 * Ask the parent page for a token and build the session of it.
 * @param {number} timeout
 * @returns {Promise<Record<string, any> | null>}
 */
export async function parentSession(timeout) {
  // The waiting, the secret and the port are app-frame.js parentAuth (secaudit 2026-10, WEB-1).
  const answer = await parentAuth(timeout);
  if (!answer) return null;
  const jwt = answer.jwt;
  const effectiveNodeUrl = answer.nodeUrl || NODE_URL;

  const session = /** @type {Record<string, any>} */ ({
    jwt,
    nodeUrl: effectiveNodeUrl,
    owner: null,
    gaii: null,
    ghii: null,
    identity: null,
    get valid() { return jwt && !isExpired(jwt); },
    async fetch(path, given = {}) {
      const opts = sentOptions(given);
      const url = nodeAddress(path, effectiveNodeUrl);
      const headers = sessionHeaders(opts.headers, jwt, opts.body);
      const resp = await fetch(url, { ...opts, headers });
      return resp.json();
    },
    async notify(title, opts = {}) {
      return session.fetch('/v1/notifications', {
        method: 'POST',
        body: JSON.stringify({ title, body: opts.body, link: notifyLink(opts.link, session), type: opts.type }),
      });
    },
  });

  const payload = parseJwt(jwt);
  if (payload) {
    session.gaii = payload.sub || null;
    session.owner = payload.owner || null;
    session.identity = session.gaii || session.ghii || null;
  }
  return session;
}
