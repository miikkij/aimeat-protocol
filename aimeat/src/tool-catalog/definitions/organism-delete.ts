/**
 * @file src/tool-catalog/definitions/organism-delete.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_organism_delete and aimeat_workspace_delete: deleting an organism, or one
 *   workspace of it, for an AI. On all three surfaces: the node's MCP endpoint
 *   (src/mcp/organism-delete.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-organism-delete.ts), the last two over DELETE /v1/organisms/:id
 *   and DELETE /v1/organisms/:id/workspace?ws=. One implementation each: operations/delete-op.ts of
 *   services/organism and services/workspace.
 *   Both ask the two words the routes ask: organism:write and memory:purge, because nothing of it can
 *   come back.
 * @structure organismDeleteTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 -- 2026-12-15 -- Initial.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const organismDeleteTools = [
    {
        name: 'aimeat_organism_delete',
        description: 'Delete an organism for good: the organism, its memberships, join requests, invitations and pending approvals, its board, every workspace with all its records, documents, drafts, version history, rows and installed workflows, its groups, its settings and its readme. Nothing goes to the deleted-memory bin, and nothing can be restored. What stays: the apps bound to the organism, which are unbound and kept by their responsible person; each member\'s own account and own memory outside the organism; and its bookkeeping entries and sent mail, which the law keeps for their own time. Only an owner of the organism does this (ACCESS_DENIED otherwise; NOT_FOUND when there is no such organism). On a team whose approval gate is on, an AI\'s delete waits for a lead and answers the approval to wait for. An organism that keeps customer due diligence records the anti-money-laundering law holds is refused with KYC_RECORDS_RETAINED: archive it instead with aimeat_organism_archive. To keep the content read-only rather than remove it, use aimeat_organism_archive. Say to the owner what will be removed and ask before you delete.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Organism', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: ['organism:write', 'memory:purge'],
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.', zod: z.string().min(1).max(100) },
        },
    },
    {
        name: 'aimeat_workspace_delete',
        description: 'Delete one workspace of an organism for good: every record, document, draft and version under it (archived ones included), the schemas locked for its spaces, the rows of its row spaces and their kept revisions, its installed workflows, and its entry in the organism\'s list of workspaces. Nothing goes to the deleted-memory bin, and nothing can be restored. What stays: the organism, its members, its other workspaces, and each member\'s own memory outside the workspace. The organism\'s creator or an admin does this (ACCESS_DENIED otherwise; NOT_FOUND when there is no such organism). On a team whose approval gate is on, an AI\'s delete waits for a lead and answers the approval to wait for. To keep the workspace read-only rather than remove it, use aimeat_organism_archive with level "workspace". Answers how much was removed: memoryKeys, schemas, rows, rowRevisions and registryCopies. Say to the owner what will be removed and ask before you delete.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Workspace', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: ['organism:write', 'memory:purge'],
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.', zod: z.string().min(1).max(100) },
            ws: { type: 'string', required: true, description: 'The id of the workspace to delete (aimeat_workspace_list), such as "ws-abc123".', zod: z.string().min(1).max(100) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
