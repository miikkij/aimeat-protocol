/**
 * @file src/tool-dispatch/member-node-forward.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A forwarded tool (tool-catalog/member-node.ts) goes through the home node's POST
 *   /v1/federation/forward, on the connector MCP and the CLI dispatch alike (federation phase 3): a call
 *   that names `node` is sent to that node, and a call that names an `organism_id` asks the route, which
 *   decides the node as the node MCP does (services/federation-acts/forward.ts nodeForCall: an
 *   organism this node does not hold and the person's membership map places on another node). When the
 *   route answers `forwarded: false` the tool's own handler runs here, unchanged; so does any other
 *   call. aimeat_discover always asks, and the route answers the person's other nodes' findings. One wrapper on the assembled table (index.ts), so neither surface can miss it; the route
 *   decides everything.
 * @structure withMemberNodeForwarding(tool)
 * @usage CONNECT_CLI_TOOLS = [...].map(withMemberNodeForwarding)
 *
 *   An answer another node composed states a writer from outside (mcp/others-text-writers.ts), so the
 *   connector MCP marks it as data. The CLI prints the envelope as it came.
 * @version-history
 *   2026-12-28 — The answer another node composed states a writer from outside (security review portion 87).
 *   2026-12-24 — The notes and message tools of a connected home account take `node` too.
 *   v1.1.0 — 2026-12-15 — A call with an `organism_id` and no `node` asks the route, which picks the node from
 *     the membership map as the node MCP does. The CLI answered NOT_FOUND for an organism on the person's
 *     other node where the node MCP forwarded the call. aimeat_discover without `node` asks the route too
 *     and adds the person's other nodes' findings as `other_servers`, as the node MCP does. A node that
 *     predates the field refuses the body with VALIDATION_ERROR, and the call then runs here as before.
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { isForwardedTool } from '../tool-catalog/member-node.js';
import { withOutsideWriter, wroteAnything } from '../mcp/others-text-writers.js';
import type { ApiResponse } from './api-client.js';
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';

/** The route's answer, stated as from outside when another node composed it: its result, or its own refusal. */
function fromThatNode(answer: ApiResponse): ApiResponse {
    const told = answer.data as { forwarded?: unknown } | undefined;
    const refusedThere = (answer.error?.details as { refused_there?: unknown } | undefined)?.refused_there === true;
    return withOutsideWriter(answer, answer.ok ? told?.forwarded === true : refusedThere);
}

export function withMemberNodeForwarding(tool: ConnectCliToolDefinition): ConnectCliToolDefinition {
    if (!isForwardedTool(tool.name)) return tool;
    return {
        ...tool,
        handler: async (ctx, input) => {
            const { node, ...rest } = (input ?? {}) as Record<string, unknown>;
            if (typeof node === 'string' && node.trim()) {
                return fromThatNode(await ctx.client.post('/v1/federation/forward', { node: node.trim(), tool: tool.name, input: rest }));
            }
            const discover = tool.name === 'aimeat_discover';
            if (!discover && !(typeof rest.organism_id === 'string' && rest.organism_id)) return tool.handler(ctx, rest as typeof input);
            const asked = await ctx.client.post('/v1/federation/forward', { tool: tool.name, input: rest });
            const told = asked.data as { forwarded?: unknown; other_servers?: unknown } | undefined;
            const stayed = asked.ok ? told?.forwarded === false : asked.error?.code === 'VALIDATION_ERROR';
            if (!stayed) return fromThatNode(asked);
            const local = await tool.handler(ctx, rest as typeof input);
            // aimeat_discover: the other nodes' findings beside this node's, as the node MCP answers them.
            const data = local.data;
            if (!discover || !asked.ok || told?.other_servers === undefined || !local.ok || !data || typeof data !== 'object' || Array.isArray(data)) return local;
            return withOutsideWriter({ ...local, data: { ...(data as Record<string, unknown>), other_servers: told.other_servers } }, wroteAnything(told.other_servers));
        },
    };
}
