/**
 * @file chat-instances.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP chat instance tools and resource registrations. Provides 3 tools for
 *   chat instance management (list, create, status) and 1 resource template for reading
 *   instance details via the MCP resource protocol.
 * @structure
 *   - registerChatInstancesTools() — registers all chat instance tools and resources on an McpServer instance
 * @usage
 *   import { registerChatInstancesTools } from './chat-instances.js';
 *   registerChatInstancesTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-26 — The chat-instance resource answers a missing id with a code and a next step.
 *   2026-11-14 — aimeat_instance_status and the chat-instance resource read through chatInstanceFor
 *     (services/chat/chat-instance-read.ts), as GET /v1/chat-instances/:id does: the operator's agent
 *     holding operator:admin reads another owner's instance, with the operator trail (unit 2b, B11).
 *   2026-11-13 — aimeat_instance_list filters by platform, as GET /v1/chat-instances does (unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-15 — The chat-instance resource refuses another owner's instance with resourceRefusal
 *     (ACCESS_DENIED and a next step) instead of the bare "Access denied" (feature-list audit #186).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-03-21 — Initial creation: 3 tools + 1 resource for chat instance management via MCP
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-08-10 -- August audit step 8: aimeat_instance_create builds no record of its own.
 *     It calls registerChatInstance (services/chat-instance-write.ts), the same write POST
 *     /v1/chat-instances uses, so the GHII check, the isAnonymous flag and the change event are
 *     decided once. The tool keeps its own text rendering.
 *   v1.3.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { registerChatInstance } from '../services/chat/instance-write.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { resourceRefusal } from './resource-refusal.js';
import { chatInstanceFor } from '../services/chat/chat-instance-read.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';

export function registerChatInstancesTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    sessionCaller?: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();
    // The session's caller (register-all.ts). Without one, an agent of its own account with no words,
    // which never passes the operator check.
    const caller = sessionCaller ?? ((): CallerContext => agentSessionCaller(agentGaii, '', [], config.nodeId, storage));

    /** Resolve owner name from agent GAII */
    function ownerName(): string {
        return localAccountName(agentGaii);
    }

    // ── Resource: chat instance ──
    mcp.registerResource(
        'chat-instance',
        new ResourceTemplate('aimeat://instances/{id}', {
            list: async () => {
                const instances = await storage.listChatInstances({ ownerName: ownerName() });
                return {
                    resources: instances.map(inst => ({
                        uri: `aimeat://instances/${encodeURIComponent(inst.id)}`,
                        name: inst.appName,
                        mimeType: 'application/json',
                        description: `Instance: ${inst.platform} (${inst.id})`,
                    })),
                };
            },
        }),
        { mimeType: 'application/json', description: 'Chat instance details' },
        async (uri, variables) => {
            const id = decodeURIComponent(variables.id as string);
            const read = await chatInstanceFor(storage, config, caller(), id);
            if (read.status === 'missing') return resourceRefusal(uri, 'NOT_FOUND', 'No chat instance of yours has this id. List your own chat instances.');

            if (read.status === 'refused') {
                return resourceRefusal(uri, 'ACCESS_DENIED', 'This chat instance belongs to someone else, so it cannot be read here. '
                    + 'List your own chat instances instead.');
            }
            const inst = read.record;

            return {
                contents: [{
                    uri: uri.toString(),
                    text: JSON.stringify({
                        id: inst.id,
                        platform: inst.platform,
                        app_name: inst.appName,
                        ghii: inst.ghii,
                        is_anonymous: inst.isAnonymous,
                        created_at: inst.createdAt,
                        last_seen: inst.lastSeen,
                        agent_gaii: inst.agentGaii ?? null,
                    }),
                    mimeType: 'application/json',
                }],
            };
        },
    );

    // ── Tool 1: aimeat_instance_list ──
    mcp.registerTool(
        'aimeat_instance_list',
        {
            description: descriptionFor('aimeat_instance_list'),
            inputSchema: zodShapeFor('aimeat_instance_list'),
            annotations: annotationsFor('aimeat_instance_list'),
        },
        async ({ platform }) => {
            // The same read filter GET /v1/chat-instances passes (unit 3b).
            const instances = await storage.listChatInstances({ ownerName: ownerName(), ...(platform ? { platform } : {}) });

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(instances.map(inst => ({
                        id: inst.id,
                        platform: inst.platform,
                        app_name: inst.appName,
                        ghii: inst.ghii,
                        is_anonymous: inst.isAnonymous,
                        created_at: inst.createdAt,
                        last_seen: inst.lastSeen,
                        agent_gaii: inst.agentGaii ?? null,
                    }))),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_instance_create ──
    mcp.registerTool(
        'aimeat_instance_create',
        {
            description: descriptionFor('aimeat_instance_create'),
            inputSchema: zodShapeFor('aimeat_instance_create'),
            annotations: annotationsFor('aimeat_instance_create'),
        },
        async ({ name, model }) => {
            // The tool's own parameter is a model id; the record's platform is its vendor segment.
            const platform = model ? model.split('-')[0] ?? 'unknown' : 'unknown';

            const out = await registerChatInstance(
                { storage, config },
                { ownerName: ownerName(), agentGaii },
                { platform, appName: name },
            );
            if (!out.ok) {
                return { content: [{ type: 'text' as const, text: out.message }], isError: true };
            }

            const { record: inst, created } = out.value;
            if (created) emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: inst.id,
                        name: inst.appName,
                        platform: inst.platform,
                        status: created ? 'created' : 'existing',
                        created_at: inst.createdAt,
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_instance_status ──
    mcp.registerTool(
        'aimeat_instance_status',
        {
            description: descriptionFor('aimeat_instance_status'),
            inputSchema: zodShapeFor('aimeat_instance_status'),
            annotations: annotationsFor('aimeat_instance_status'),
        },
        async ({ instance_id }) => {
            const read = await chatInstanceFor(storage, config, caller(), instance_id);
            if (read.status === 'missing') {
                return { content: [{ type: 'text' as const, text: 'Instance not found' }], isError: true };
            }

            if (read.status === 'refused') {
                return { content: [{ type: 'text' as const, text: 'Access denied' }], isError: true };
            }
            const inst = read.record;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: inst.id,
                        platform: inst.platform,
                        app_name: inst.appName,
                        ghii: inst.ghii,
                        is_anonymous: inst.isAnonymous,
                        created_at: inst.createdAt,
                        last_seen: inst.lastSeen,
                        agent_gaii: inst.agentGaii ?? null,
                        node_id: inst.nodeId,
                    }),
                }],
            };
        },
    );
}
