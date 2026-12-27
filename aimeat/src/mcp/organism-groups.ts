/**
 * @file src/mcp/organism-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP tools for an organism's groups: aimeat_organism_groups (GET
 *   /v1/organisms/:id/groups), aimeat_organism_groups_settings (PATCH /v1/organisms/:id/groups),
 *   aimeat_organism_group_save (PUT /v1/organisms/:id/groups/:groupId) and
 *   aimeat_organism_group_delete (DELETE /v1/organisms/:id/groups/:groupId). Each calls the service
 *   function its route calls (services/organism-groups/groups.ts) with the session's caller; this file
 *   decides nothing and reads no storage.
 * @structure registerOrganismGroupTools()
 * @usage registerOrganismGroupTools(mcp, storage, config, caller) — from mcp/register-all.ts
 * @version-history
 *   v1.2.0 -- 2026-12-15 -- aimeat_organism_groups_settings takes detach_connection (F-dd4309bf83).
 *   v1.1.0 -- 2026-12-05 -- aimeat_organism_groups_settings; the save takes directory_group; the list answers the
 *     directory part to a creator's or an admin's agent.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { emitChange } from '../services/event-bus.js';
import { listOrganismGroups, saveOrganismGroup, deleteOrganismGroup, setGroupsDirectorySettings } from '../services/organism-groups/groups.js';

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerOrganismGroupTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    /** The session's caller: its standing in the organism decides. */
    caller: () => CallerContext,
): void {
    const deps = { storage, config };

    // ── Tool: aimeat_organism_groups ── Mirrors GET /v1/organisms/:id/groups.
    mcp.registerTool(
        'aimeat_organism_groups',
        {
            description: descriptionFor('aimeat_organism_groups'),
            inputSchema: zodShapeFor('aimeat_organism_groups'),
            annotations: annotationsFor('aimeat_organism_groups'),
        },
        async ({ organism_id }) => {
            const out = await listOrganismGroups(deps, caller(), organism_id);
            if (!out.ok) return toolError(out.code, out.message);
            return json({ organism_id, groups: out.data.groups, count: out.data.groups.length, ...(out.data.directory ? { directory: out.data.directory } : {}) });
        },
    );

    // ── Tool: aimeat_organism_groups_settings ── Mirrors PATCH /v1/organisms/:id/groups.
    mcp.registerTool(
        'aimeat_organism_groups_settings',
        {
            description: descriptionFor('aimeat_organism_groups_settings'),
            inputSchema: zodShapeFor('aimeat_organism_groups_settings'),
            annotations: annotationsFor('aimeat_organism_groups_settings'),
        },
        async ({ organism_id, directory_mode, dismiss_suggestion, restore_suggestion, detach_connection }) => {
            const out = await setGroupsDirectorySettings(deps, caller(), organism_id, { directory_mode, dismiss_suggestion, restore_suggestion, detach_connection });
            if (!out.ok) return toolError(out.code, out.message);
            emitChange('organisms');
            return json({ organism_id, ...out.data });
        },
    );

    // ── Tool: aimeat_organism_group_save ── Mirrors PUT /v1/organisms/:id/groups/:groupId.
    mcp.registerTool(
        'aimeat_organism_group_save',
        {
            description: descriptionFor('aimeat_organism_group_save'),
            inputSchema: zodShapeFor('aimeat_organism_group_save'),
            annotations: annotationsFor('aimeat_organism_group_save'),
        },
        async ({ organism_id, group_id, name, description, members, directory_group }) => {
            const out = await saveOrganismGroup(deps, caller(), organism_id, group_id, { name, description, members, directory_group });
            if (!out.ok) return toolError(out.code, out.message);
            emitChange('organisms');
            return json({ organism_id, ...out.data });
        },
    );

    // ── Tool: aimeat_organism_group_delete ── Mirrors DELETE /v1/organisms/:id/groups/:groupId.
    mcp.registerTool(
        'aimeat_organism_group_delete',
        {
            description: descriptionFor('aimeat_organism_group_delete'),
            inputSchema: zodShapeFor('aimeat_organism_group_delete'),
            annotations: annotationsFor('aimeat_organism_group_delete'),
        },
        async ({ organism_id, group_id }) => {
            const out = await deleteOrganismGroup(deps, caller(), organism_id, group_id);
            if (!out.ok) return toolError(out.code, out.message);
            emitChange('organisms');
            return json({ organism_id, ...out.data });
        },
    );
}
