/**
 * @file src/mcp/organism-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP tools that delete an organism and one workspace of it:
 *   aimeat_organism_delete (DELETE /v1/organisms/:id) and aimeat_workspace_delete
 *   (DELETE /v1/organisms/:id/workspace?ws=). Each calls the service function its route calls
 *   (operations/delete-op.ts of services/organism and services/workspace) with the session's caller; this file decides nothing and reads
 *   no storage. The scope words (organism:write and memory:purge) are the catalog entry's
 *   (tool-catalog/definitions/organism-delete.ts), asked where every tool's are.
 * @structure registerOrganismDeleteTools()
 * @usage registerOrganismDeleteTools(mcp, storage, config, caller) — from mcp/register-all.ts
 * @version-history
 *   v1.0.0 -- 2026-12-15 -- Initial.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { deleteOrganismOp } from '../services/organism/operations/delete-op.js';
import { deleteWorkspaceOp } from '../services/workspace/operations/delete-op.js';

const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerOrganismDeleteTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    /** The session's caller: its account's standing in the organism decides. */
    caller: () => CallerContext,
): void {
    const deps = { storage, config };

    // ── Tool: aimeat_organism_delete ── Mirrors DELETE /v1/organisms/:id.
    mcp.registerTool(
        'aimeat_organism_delete',
        {
            description: descriptionFor('aimeat_organism_delete'),
            inputSchema: zodShapeFor('aimeat_organism_delete'),
            annotations: annotationsFor('aimeat_organism_delete'),
        },
        async ({ organism_id }) => {
            const out = await deleteOrganismOp(deps, caller(), organism_id);
            if (!out.ok) return toolError(out.code, out.details ? `${out.message} ${JSON.stringify(out.details)}` : out.message);
            return json({ organism_id, ...out.data });
        },
    );

    // ── Tool: aimeat_workspace_delete ── Mirrors DELETE /v1/organisms/:id/workspace?ws=.
    mcp.registerTool(
        'aimeat_workspace_delete',
        {
            description: descriptionFor('aimeat_workspace_delete'),
            inputSchema: zodShapeFor('aimeat_workspace_delete'),
            annotations: annotationsFor('aimeat_workspace_delete'),
        },
        async ({ organism_id, ws }) => {
            const out = await deleteWorkspaceOp(deps, caller(), organism_id, ws);
            if (!out.ok) return toolError(out.code, out.details ? `${out.message} ${JSON.stringify(out.details)}` : out.message);
            return json({ organism_id, ws, ...out.data });
        },
    );
}
