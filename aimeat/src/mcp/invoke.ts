/**
 * @file src/mcp/invoke.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `aimeat_invoke` on the node's MCP surface: run a capability found with
 *   `aimeat_discover`.
 *
 *   ITS OWN MODULE because it needs the session's raw bearer, which `registerCoreTools` does not
 *   take and should not start taking for one tool. `registerCapabilitiesTools` already gets
 *   `getToken` for the same reason, and this follows it.
 *
 *   The call runs as the CALLER: services/node/invoke.ts dispatches over loopback with this bearer
 *   through the node's real routes, so this tool can do exactly what its caller can do and nothing
 *   more. That is also why there is no scope on it — the scope that matters belongs to whatever it
 *   dispatches to, and is checked there.
 * @structure registerInvokeTool(mcp, config, getToken, getAgentGaii, getOwner)
 * @usage registerInvokeTool(mcp, config, getToken, () => agentGaii);
 * @version-history
 *   2026-12-17 — The capability runs with the caller's own account name (getOwner; services/node/invoke.ts).
 *   2026-11-14 — A route capability's answer carries the route's own status (services/invoke/route-invoke.ts).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-09-01 — Initial (Agent v2, V2: discover + invoke).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import { parseGaiiLoose } from '../utils/gaii.js';
import { invokeNodeCapability } from '../services/node/invoke.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';

export function registerInvokeTool(
    mcp: McpServer,
    config: AimeatConfig,
    getToken: () => string | undefined,
    getAgentGaii: () => string,
    /** The session's caller: its account name goes to the handler (services/node/invoke.ts InvokeArgs.owner). */
    getOwner: () => string = () => '',
): void {
    mcp.registerTool(
        'aimeat_invoke',
        {
            description: descriptionFor('aimeat_invoke'),
            inputSchema: zodShapeFor('aimeat_invoke'),
            annotations: annotationsFor('aimeat_invoke'),
        },
        async ({ capability, input }) => {
            const agentGaii = getAgentGaii();
            const out = await invokeNodeCapability(config, {
                id: capability,
                input,
                bearer: getToken(),
                agentName: parseGaiiLoose(agentGaii).agent || agentGaii,
                owner: getOwner(),
            });
            if (!out.ok) {
                // The refusal text plus its code, because a model reading this has to be able to
                // tell "you named nothing that exists" from "that capability said no".
                return {
                    content: [{ type: 'text' as const, text: JSON.stringify({ code: out.code, message: out.message, details: out.details }) }],
                    isError: true,
                };
            }
            const status = out.status !== undefined ? { status: out.status } : {};
            return { content: [{ type: 'text' as const, text: JSON.stringify({ capability: out.capability, ...status, result: out.result }) }] };
        },
    );
}
