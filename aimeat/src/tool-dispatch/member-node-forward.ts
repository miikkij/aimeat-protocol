/**
 * @file src/tool-dispatch/member-node-forward.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A forwarded tool (tool-catalog/member-node.ts) that names `node` is sent to that node
 *   through the home node's POST /v1/federation/forward, on the connector MCP and the CLI dispatch
 *   alike (federation phase 3). Without `node` the tool's own handler runs, unchanged. One wrapper on
 *   the assembled table (index.ts), so neither surface can miss it; the route decides everything.
 * @structure withMemberNodeForwarding(tool)
 * @usage CONNECT_CLI_TOOLS = [...].map(withMemberNodeForwarding)
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { isMemberNodeTool } from '../tool-catalog/member-node.js';
import type { ConnectCliToolDefinition } from './tool-call-helpers.js';

export function withMemberNodeForwarding(tool: ConnectCliToolDefinition): ConnectCliToolDefinition {
    if (!isMemberNodeTool(tool.name)) return tool;
    return {
        ...tool,
        handler: (ctx, input) => {
            const { node, ...rest } = (input ?? {}) as Record<string, unknown>;
            if (typeof node === 'string' && node.trim()) {
                return ctx.client.post('/v1/federation/forward', { node: node.trim(), tool: tool.name, input: rest });
            }
            return tool.handler(ctx, rest as typeof input);
        },
    };
}
