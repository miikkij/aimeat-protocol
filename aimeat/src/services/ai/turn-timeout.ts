/**
 * @file src/services/ai/turn-timeout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long model work on a route may take, in one place: the LLM route's turn, and the
 *   routes whose own socket limit is longer than a caller's general one (ROUTE_WAIT_MS).
 *
 *   The LLM route (routes/llm-proxy.ts) holds its socket this long, because a reasoning model can
 *   think for minutes. A call forwarded over the connector tunnel used the tunnel's general limit
 *   (connect_tunnel.request_timeout_ms, 30 seconds by default), so a crew whose model calls go
 *   through its connector lost every turn over 30 seconds. The tunnel now lets a forward of this
 *   route ask for this limit (connect-tunnel/forward.ts), and the connector asks for it
 *   (cli/connect/mcp/local-server.ts).
 *
 *   The same holds for the routes in ROUTE_WAIT_MS: the route sets its socket limit from the table,
 *   the connector's client waits that long (tool-dispatch/api-client.ts), and the tunnel grants it.
 * @structure LLM_TURN_TIMEOUT_MS · LLM_ROUTE_PREFIX · isLlmRoutePath(pathname) · ROUTE_WAIT_MS · routeWaitMs(pathname)
 * @usage import { ROUTE_WAIT_MS, routeWaitMs } from '../services/ai/turn-timeout.js';
 * @version-history
 *   2026-12-29 — ROUTE_WAIT_MS and routeWaitMs(): the model routes outside /v1/llm/ whose limit is longer
 *     than the connector's general one. A tool on one of them was stopped at 30 seconds over the tunnel
 *     and at 120 seconds without it, and the node's answer was lost (security review portion 92, I-1).
 *   v1.0.0 — 2026-12-01 — Moved out of routes/llm-proxy.ts so the tunnel and the connector read the same limit.
 */

/** A turn can take minutes when the model is reasoning; the default socket timeout is not enough. */
export const LLM_TURN_TIMEOUT_MS = 10 * 60_000;

/** The LLM route's path prefix. */
export const LLM_ROUTE_PREFIX = '/v1/llm/';

/** Is this a path on the LLM route? Give it the NORMALIZED pathname (a URL's `pathname`), never a raw request string. */
export function isLlmRoutePath(pathname: string): boolean {
  return pathname.startsWith(LLM_ROUTE_PREFIX);
}

/**
 * The routes that do one piece of model work inside the request, and how long each allows it. The route
 * reads its own limit from here, so a caller that waits this long never gives up before the route does.
 */
export const ROUTE_WAIT_MS = {
  '/v1/living/author': 600_000,
  '/v1/ai/image': 300_000,
  '/v1/ai/transcribe': 180_000,
  '/v1/ai/embed': 180_000,
  '/v1/ai/stream': 180_000,
  '/v1/ai/speak': 180_000,
} as const;

/**
 * How long a caller waits for this path when that is longer than its general limit, or null for every
 * other path. An exact match, on the NORMALIZED pathname without its query.
 */
export function routeWaitMs(pathname: string): number | null {
  if (isLlmRoutePath(pathname)) return LLM_TURN_TIMEOUT_MS;
  return Object.hasOwn(ROUTE_WAIT_MS, pathname) ? ROUTE_WAIT_MS[pathname as keyof typeof ROUTE_WAIT_MS] : null;
}
