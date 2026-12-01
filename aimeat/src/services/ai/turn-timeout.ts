/**
 * @file src/services/ai/turn-timeout.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long one model turn on the LLM route may take, in one place.
 *
 *   The LLM route (routes/llm-proxy.ts) holds its socket this long, because a reasoning model can
 *   think for minutes. A call forwarded over the connector tunnel used the tunnel's general limit
 *   (connect_tunnel.request_timeout_ms, 30 seconds by default), so a crew whose model calls go
 *   through its connector lost every turn over 30 seconds. The tunnel now lets a forward of this
 *   route ask for this limit (connect-tunnel/forward.ts), and the connector asks for it on the
 *   LLM route only (cli/connect/mcp/local-server.ts).
 * @structure LLM_TURN_TIMEOUT_MS · LLM_ROUTE_PREFIX · isLlmRoutePath(pathname)
 * @usage import { LLM_TURN_TIMEOUT_MS, isLlmRoutePath } from '../services/ai/turn-timeout.js';
 * @version-history
 *   v1.0.0 — 2026-12-01 — Moved out of routes/llm-proxy.ts so the tunnel and the connector read the same limit.
 */

/** A turn can take minutes when the model is reasoning; the default socket timeout is not enough. */
export const LLM_TURN_TIMEOUT_MS = 10 * 60_000;

/** The LLM route's path prefix: the one route a tunnel forward may ask the longer limit for. */
export const LLM_ROUTE_PREFIX = '/v1/llm/';

/** Is this a path on the LLM route? Give it the NORMALIZED pathname (a URL's `pathname`), never a raw request string. */
export function isLlmRoutePath(pathname: string): boolean {
  return pathname.startsWith(LLM_ROUTE_PREFIX);
}
