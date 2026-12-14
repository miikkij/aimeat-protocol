/**
 * @file src/middleware/route-path-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of a request path that a list of routes is compared with: lower case, and no
 *   trailing slash. Express routes a path whatever its letter case (no router on this node sets
 *   caseSensitive) and with or without a trailing slash (no router sets strict), so /V1/Memory/x/
 *   reaches the /v1/memory/:key handler. A check that compares the path as sent while the router
 *   folds it reads a different route than the one that runs; the body guard's contract lookup did,
 *   and enforce mode was skipped by changing a letter's case (F-cebbb03f7f, coherence R10).
 * @structure routePathKey(path)
 * @usage if (COOKIE_AUTHED_PATHS.has(routePathKey(req.path))) …
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial: the one comparison the path lists in cors.ts, app-origin-sign-in.ts,
 *     content-access-gate.ts, auth/middleware.ts and services/openapi-body-contract.ts use.
 */

/** `path` lower-cased, its trailing slashes removed; the root stays `/`. */
export function routePathKey(path: string): string {
  const lower = String(path).toLowerCase();
  return lower.replace(/\/+$/, '') || '/';
}
