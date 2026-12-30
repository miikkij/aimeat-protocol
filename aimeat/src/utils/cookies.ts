/**
 * @file src/utils/cookies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two cookie questions several files answered with their own copy: does this request
 *   come over https (so a cookie it gets carries Secure), and what is the first value of one cookie
 *   name in a Cookie header. No Express type: a request is read through the two fields asked.
 *
 *   Moved here with no change in what any caller answers (coherence R3, R4): cookieSecure from
 *   middleware/oauth-round-cookie.ts, services/owner/session.ts, services/sso/external-login.ts and
 *   routes/ghii/login-link-second-factor.ts; cookieValue from middleware/oauth-round-cookie.ts,
 *   routes/origin-grant-cookie.ts and services/sso/external-login.ts. The readers that answer differently
 *   (every value of a name in services/owner/session.ts, the undecoded value in
 *   routes/origin-owner-cookie.ts) keep their own.
 * @structure cookieSecure(req) · cookieValue(header, name, onMalformed)
 * @usage const secure = cookieSecure(req); const v = cookieValue(req.headers.cookie, 'name');
 * @version-history
 *   2026-12-30 — routes/admin.ts and routes/ghii/login-link-second-factor.ts read theirs here too: a value
 *     that does not decode answered 500 there.
 *   v1.0.0 — 2026-12-14 — Initial (coherence R3, R4).
 */

/** The two fields of a request cookieSecure reads. */
export interface SecureSignals {
  secure?: boolean;
  headers: { [name: string]: string | string[] | undefined };
}

/** Whether this request came over https, directly or through the node's proxy. */
export function cookieSecure(req: SecureSignals): boolean {
  return !!req.secure || req.headers['x-forwarded-proto'] === 'https';
}

/**
 * The first value of the cookie `name` in a Cookie header, percent-decoded; null when the header has
 * no such cookie. A value that is not valid percent-encoding answers what `onMalformed` returns (null
 * by default), so each caller keeps its own log line and its own answer for it.
 */
export function cookieValue(
  header: string | undefined, name: string, onMalformed: (err: unknown) => string | null = () => null,
): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1 || part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch (err) {
      // The failure goes to the caller's onMalformed, which writes its own log line and answers.
      return onMalformed(err);
    }
  }
  return null;
}
