/**
 * @file src/middleware/mcp-endpoints.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which requests carry MCP calls. The guards that hold a caller to reading
 *   (usage-watch-guard.ts, account-read-only-guard.ts) leave these to the tool wrapper
 *   (mcp/tool-usage-wrap.ts), where the tool is known.
 * @structure isMcpEndpoint(path)
 * @usage if (isMcpEndpoint(req.path)) next();
 * @version-history
 *   v1.0.0 — 2026-12-27 — Extracted from usage-watch-guard.ts, for a second guard.
 */
import { routePathKey } from './route-path-key.js';

/** The MCP endpoints, the purpose surfaces /v2/mcp/<role> included. */
const MCP_PATHS = ['/v1/mcp', '/mcp', '/v2/mcp'];

/** Whether this path is an MCP endpoint. The path is read as the router folds it. */
export function isMcpEndpoint(path: string): boolean {
  const key = routePathKey(path);
  return MCP_PATHS.some(p => key === p || key.startsWith(`${p}/`));
}
