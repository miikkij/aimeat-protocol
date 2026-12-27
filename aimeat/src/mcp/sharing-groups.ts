/**
 * @file sharing-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for sharing groups: the audience (list, get, create, add/remove members)
 *   and what it reaches (share create/list/revoke).
 * @structure
 *   - registerSharingGroupTools() -- registers all sharing group tools on an McpServer instance
 * @usage
 *   import { registerSharingGroupTools } from './sharing-groups.js';
 *   registerSharingGroupTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-14 — aimeat_share_list direction incoming answers each share without the owner's note, as
 *     GET /v1/shares/incoming does: the list comes from listIncomingShares, which leaves the note out
 *     for a reader who is not the share's owner (services/sharing-groups/group-shares.ts shareForReader; F-598250ef6e).
 *   2026-11-13 — SECURITY: aimeat_group_list and aimeat_group_get ask services/sharing-groups/reach.ts, as
 *     GET /v1/groups and GET /v1/groups/:id do: the owner's groups only to an agent holding consent:groups,
 *     else its own (developer ruling 2026-11-13; structure programme 2026-11, unit 7).
 *   2026-11-13 — aimeat_group_create hands default_permissions to createSharingGroup, as POST
 *     /v1/groups does (structure programme 2026-11, unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.4.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.1.0 -- 2026-09-08 -- A refusal carries its code (`CODE: message`), as the REST doors and the
 *     neighbouring MCP files do; an agent had only the sentence to match on (e2e-mcp-groups-shares).
 *   v1.0.0 -- 2026-05-21 -- Initial creation for Agent Dashboard Phase 1
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.4.0 -- 2026-08-11 -- aimeat_share_create / _list / _revoke: the agent surface for key-space
 *     shares, calling the same services/sharing-groups/group-shares.ts the REST routes call. Without them an agent
 *     could assemble an audience over MCP and then have nothing to give it.
 *   v1.3.0 -- 2026-08-11 -- The three writes go through services/sharing-groups/sharing-group-members.ts instead of
 *     storage: validation, the member's address, the record build and the change event are the same
 *     ones POST /v1/groups applies. These tools render the answer and nothing else.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { emitChange } from '../services/event-bus.js';
import {
    createSharingGroup,
    addSharingGroupMember,
    removeSharingGroupMember,
} from '../services/sharing-groups/sharing-group-members.js';
import {
    createShare,
    revokeShare,
    listOutgoingShares,
    listIncomingShares,
    type ReaderShare,
} from '../services/sharing-groups/group-shares.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { sharingGroupsFor, sharingGroupFor } from '../services/sharing-groups/reach.js';

export function registerSharingGroupTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** The session's scopes. Unused here: the session caller below carries them. */
    _sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts), for the share services. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    /** Resolve the owner's GHII (owner@nodeId) from the agent's GAII. */
    function getOwnerGhii(): string {
        const parsed = parseGAII(agentGaii);
        if (parsed) return `${localAccountName(agentGaii)}@${config.nodeId}`;
        // Fallback: treat agentGaii as an owner name
        return `${agentGaii}@${config.nodeId}`;
    }

    // ── Tool 1: aimeat_group_list ──
    mcp.registerTool(
        'aimeat_group_list',
        {
            description: descriptionFor('aimeat_group_list'),
            inputSchema: zodShapeFor('aimeat_group_list'),
            annotations: annotationsFor('aimeat_group_list'),
        },
        async () => {
            // The groups GET /v1/groups lists to the same caller (services/sharing-groups/reach.ts):
            // the owner's with consent:groups, else only the agent's own (ruling 2026-11-13).
            const all = await sharingGroupsFor(storage, caller());

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(all.map(g => ({
                        id: g.id,
                        name: g.name,
                        description: g.description,
                        owner_gaii: g.ownerGaii,
                        member_count: g.members.length,
                        default_permissions: g.defaultPermissions,
                        created_at: g.createdAt,
                        updated_at: g.updatedAt,
                    }))),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_group_get ──
    mcp.registerTool(
        'aimeat_group_get',
        {
            description: descriptionFor('aimeat_group_get'),
            inputSchema: zodShapeFor('aimeat_group_get'),
            annotations: annotationsFor('aimeat_group_get'),
        },
        async ({ group_id }) => {
            // The read GET /v1/groups/:id answers the same caller (services/sharing-groups/reach.ts).
            const found = await sharingGroupFor(storage, caller(), group_id);
            if (!found.ok) {
                return { content: [{ type: 'text' as const, text: found.code === 'NOT_FOUND' ? 'Sharing group not found' : 'Access denied' }], isError: true };
            }
            const group = found.group;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: group.id,
                        name: group.name,
                        description: group.description,
                        owner_gaii: group.ownerGaii,
                        members: group.members.map(m => ({
                            identifier: m.identifier,
                            identifier_type: m.identifierType,
                            permissions: m.permissions,
                            added_at: m.addedAt,
                            added_by: m.addedBy,
                        })),
                        default_permissions: group.defaultPermissions,
                        created_at: group.createdAt,
                        updated_at: group.updatedAt,
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_group_create ──
    mcp.registerTool(
        'aimeat_group_create',
        {
            description: descriptionFor('aimeat_group_create'),
            inputSchema: zodShapeFor('aimeat_group_create'),
            annotations: annotationsFor('aimeat_group_create'),
        },
        async ({ name, description, members, default_permissions }) => {
            const ownerGhii = getOwnerGhii();

            // The ceiling, the shape limits, the member's stored address and the record build are
            // services/sharing-groups/sharing-group-members.ts, because POST /v1/groups decides them too. The
            // service also emits the `groups` change event to the owner's open browser; the
            // notification below is the MCP session's own.
            const created = await createSharingGroup({ storage, config }, ownerGhii, { name, description, members, ...(default_permissions ? { default_permissions } : {}) });
            if (!created.ok) return { content: [{ type: 'text' as const, text: `${created.code}: ${created.message}` }], isError: true };
            const record = created.group;

            emitResourceListChanged(agentGaii);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        created: true,
                        group: {
                            id: record.id,
                            name: record.name,
                            description: record.description,
                            owner_gaii: record.ownerGaii,
                            member_count: record.members.length,
                            default_permissions: record.defaultPermissions,
                            created_at: record.createdAt,
                        },
                    }),
                }],
            };
        },
    );

    // ── Tool 4: aimeat_group_add_member ──
    mcp.registerTool(
        'aimeat_group_add_member',
        {
            description: descriptionFor('aimeat_group_add_member'),
            inputSchema: zodShapeFor('aimeat_group_add_member'),
            annotations: annotationsFor('aimeat_group_add_member'),
        },
        async ({ group_id, identifier, identifier_type, permissions }) => {
            const ownerGhii = getOwnerGhii();

            // Ownership, the ceiling, the duplicate test, the member's stored address and the write
            // are services/sharing-groups/sharing-group-members.ts. The HTTP door decides them too, and a sharing
            // group IS the boundary of who reads the owner's memory.
            const added = await addSharingGroupMember({ storage, config }, ownerGhii, group_id, {
                identifier,
                identifier_type,
                permissions,
            });
            if (!added.ok) return { content: [{ type: 'text' as const, text: `${added.code}: ${added.message}` }], isError: true };
            const newMember = added.member;

            // The members view must not go stale while an agent changes it. The service has already
            // told the owner's browser; this tells the MCP session holding the resource.
            emitResourceUpdated(agentGaii, `aimeat://groups/${encodeURIComponent(group_id)}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        added: true,
                        group_id,
                        member: {
                            identifier: newMember.identifier,
                            identifier_type: newMember.identifierType,
                            permissions: newMember.permissions,
                        },
                    }),
                }],
            };
        },
    );

    // ── Tool 5: aimeat_group_remove_member ──
    mcp.registerTool(
        'aimeat_group_remove_member',
        {
            description: descriptionFor('aimeat_group_remove_member'),
            inputSchema: zodShapeFor('aimeat_group_remove_member'),
            annotations: annotationsFor('aimeat_group_remove_member'),
        },
        async ({ group_id, identifier }) => {
            const ownerGhii = getOwnerGhii();

            const removed = await removeSharingGroupMember({ storage, config }, ownerGhii, group_id, identifier);
            if (!removed.ok) return { content: [{ type: 'text' as const, text: `${removed.code}: ${removed.message}` }], isError: true };

            // The members view must not go stale while an agent changes it. The service has already
            // told the owner's browser; this tells the MCP session holding the resource.
            emitResourceUpdated(agentGaii, `aimeat://groups/${encodeURIComponent(group_id)}`);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        removed: true,
                        group_id,
                        identifier,
                    }),
                }],
            };
        },
    );

    // ── Key-space shares ──
    // The group says WHO; a share says WHAT. Without these an agent could assemble an audience over
    // MCP and then have nothing to give it, which is the shape the whole feature was stuck in.

    // A reader's share (direction incoming) carries no note: services/sharing-groups/group-shares.ts shareForReader.
    const shareJson = (s: ReaderShare) => ({
        id: s.id,
        group_id: s.groupId,
        owner_gaii: s.ownerGaii,
        key_pattern: s.keyPattern,
        note: s.note ?? null,
        expires_at: s.expiresAt ?? null,
        created_at: s.createdAt,
    });
    /** The share services' caller, from the session caller: the owner's account, the agent, its scopes. */
    const shareCaller = () => {
        const session = caller();
        return {
            ownerGaii: session.ownerGhii,
            principal: session.principal,
            scopes: [...session.scopes],
            roles: [...session.roles],
        };
    };

    // ── Tool 6: aimeat_share_create ──
    mcp.registerTool(
        'aimeat_share_create',
        {
            description: descriptionFor('aimeat_share_create'),
            inputSchema: zodShapeFor('aimeat_share_create'),
            annotations: annotationsFor('aimeat_share_create'),
        },
        async ({ group_id, key_pattern, note, expires_at }) => {
            const created = await createShare(
                { storage, newId: () => randomUUID(), now: () => new Date().toISOString() },
                shareCaller(),
                { groupId: group_id, keyPattern: key_pattern, note, expiresAt: expires_at ?? null },
            );
            if (!created.ok) return { content: [{ type: 'text' as const, text: `${created.code}: ${created.message}` }], isError: true };
            emitResourceUpdated(agentGaii, `aimeat://groups/${encodeURIComponent(group_id)}`);
            emitChange('groups');
            return { content: [{ type: 'text' as const, text: JSON.stringify({ share: shareJson(created.value) }) }] };
        },
    );

    // ── Tool 7: aimeat_share_list ──
    mcp.registerTool(
        'aimeat_share_list',
        {
            description: descriptionFor('aimeat_share_list'),
            inputSchema: zodShapeFor('aimeat_share_list'),
            annotations: annotationsFor('aimeat_share_list'),
        },
        async ({ direction }) => {
            const shares = direction === 'incoming'
                ? await listIncomingShares(storage, agentGaii)
                : await listOutgoingShares(storage, getOwnerGhii());
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({ direction, shares: shares.map(shareJson), total: shares.length }),
                }],
            };
        },
    );

    // ── Tool 8: aimeat_share_revoke ──
    mcp.registerTool(
        'aimeat_share_revoke',
        {
            description: descriptionFor('aimeat_share_revoke'),
            inputSchema: zodShapeFor('aimeat_share_revoke'),
            annotations: annotationsFor('aimeat_share_revoke'),
        },
        async ({ share_id }) => {
            const revoked = await revokeShare({ storage }, shareCaller(), share_id);
            if (!revoked.ok) return { content: [{ type: 'text' as const, text: `${revoked.code}: ${revoked.message}` }], isError: true };
            emitResourceUpdated(agentGaii, `aimeat://groups/${encodeURIComponent(revoked.value.groupId)}`);
            emitChange('groups');
            return { content: [{ type: 'text' as const, text: JSON.stringify({ revoked: true, share: shareJson(revoked.value) }) }] };
        },
    );
}
