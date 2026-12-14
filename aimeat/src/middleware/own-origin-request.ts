/**
 * @file src/middleware/own-origin-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Did this node's own page, a navigation, or a client that is not a browser make this
 *   request? A cookie route that changes the browser's session asks it, because an app origin is
 *   same-site with the apex: a `SameSite=Strict` cookie rides along on a simple POST an app page sends
 *   with `credentials: 'include'`, and CORS stops the page reading the answer, not the request
 *   running. Sec-Fetch-Site and Origin are set by the browser, and page script cannot change them. A
 *   request with neither (curl, an agent's HTTP client, an older browser's navigation) passes.
 *
 *   The same test as auth/middleware.ts requestMadeByThisOrigin, which keeps the PAT browser session
 *   from being set from another origin (secaudit2026oct22); that copy can import this one.
 * @structure requestMadeByThisOrigin(req, baseUrl)
 * @usage if (requestMadeByThisOrigin(req, config.baseUrl)) clearTheSession();
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial: POST /v1/auth/revoke ends the cookie session only for its own
 *     origin's request (lead routes/auth.ts:674).
 */
import type { Request } from 'express';

/** True when the browser says this origin composed the request, or the caller is not a browser. */
export function requestMadeByThisOrigin(req: Request, baseUrl: string): boolean {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site !== 'none' && site !== 'same-origin') return false;
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  if (!origin) return true;
  if (origin === `${req.protocol}://${req.get('host') ?? ''}`) return true;
  return URL.canParse(baseUrl) && new URL(baseUrl).origin === origin;
}
