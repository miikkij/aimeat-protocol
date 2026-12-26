/**
 * @file src/mcp/package-install-requests.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_package_install_requests on the node's own MCP surface: list the owner's
 *   package install requests, read one, approve or decline one.
 *
 *   WHY FROM A CHAT. An owner's AI chat is an agent (mcp/oauth.ts mints role agent), so an
 *   owner-in-person door is out of its reach. The owner can still settle a request by talking: an
 *   agent of theirs decides it here, under the rule device authorization already uses for a sibling
 *   agent (services/packages/install/internal/package-install-request-policy.ts). It may approve only a request it did not
 *   file, and only when it holds every word the install needs; otherwise it is refused and told the
 *   owner can approve on their Notifications page. Declining it may do for any request but its own.
 *
 *   ONE IMPLEMENTATION. The work is services/packages/install/package-install-requests.ts, the same functions the
 *   /v1/package-install-requests doors call; this file resolves who is asking and renders the answer.
 *   packages:write is its word in TOOL_SCOPES, the one those doors ask.
 * @structure registerPackageInstallRequestTools(mcp, storage, config, getAgentGaii, sessionScopes, caller, peers)
 * @usage registerPackageInstallRequestTools(mcp, storage, config, agentGaii, scopes, caller, peers);  // register-all.ts
 * @version-history
 *   2026-12-26 — The tool takes the peers, so an approval can fetch a package the installed one names
 *     (coherence review of portion 73, C2).
 *   2026-11-04 — The running scheduler is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveScheduler (codebase analysis 2026-11-03, item D-i).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-09-25 — Initial: package installs by agents become requests.
 *   v1.0.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { toolError } from './tool-error.js';
import { listRequestsFor, readRequestFor, decideInstallRequest } from '../services/packages/install/package-install-requests.js';
import { nodeContext } from '../services/node/context.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import type { PeerInfo } from '../services/federation.js';

export function registerPackageInstallRequestTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    _getAgentGaii: () => string,
    _sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts). */
    caller: () => CallerContext,
    /** Where an approved package fetches one it names that this node does not have. */
    peers: Map<string, PeerInfo>,
): void {
    mcp.registerTool('aimeat_package_install_requests', { description: descriptionFor('aimeat_package_install_requests'), inputSchema: zodShapeFor('aimeat_package_install_requests'), annotations: annotationsFor('aimeat_package_install_requests') }, async ({ request_id, decision }) => {
        // Every MCP session is an agent's. The owner it acts for comes from its identity, never input:
        // the session caller.
        const who = caller().auth;
        const deps = { storage, config, peers, scheduler: nodeContext().scheduler ?? undefined };

        if (decision !== undefined) {
            if (!request_id) return { ...toolError('INVALID_INPUT', 'Name the request to decide with request_id. List them by calling this tool with no arguments.') };
            const out = await decideInstallRequest(deps, who, request_id, decision);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ decision: out.decision, request: out.request }) }] };
        }
        if (request_id) {
            const out = await readRequestFor(deps, who, request_id);
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ request: out.request }) }] };
        }
        const out = await listRequestsFor(deps, who);
        if (!out.ok) return { ...toolError(out.code, out.message) };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ requests: out.requests, waiting: out.waiting }) }] };
    });
}
