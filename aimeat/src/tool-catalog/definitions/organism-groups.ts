/**
 * @file src/tool-catalog/definitions/organism-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_organism_groups, aimeat_organism_group_save and aimeat_organism_group_delete: the
 *   groups of an organism (named sets of its members) for an AI. On all three surfaces: the node's MCP
 *   endpoint (src/mcp/organism-groups.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-organism-groups.ts), the last two over GET, PUT and DELETE
 *   /v1/organisms/:id/groups[/:groupId]. One implementation: services/organism/groups.ts.
 * @structure organismGroupTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const GROUP_ID = { type: 'string', required: true, description: 'The group\'s id in the organism: a lowercase slug (letters, digits and -), such as "finance-supervisors".' } as const;

export const organismGroupTools = [
    {
        name: 'aimeat_organism_groups',
        description: 'The groups of an organism your owner is an active member of. A group is a named set of the organism\'s members, such as "Finance supervisors"; a role and an organisation unit are both just groups. A question step of a workspace workflow can be put to a group (by: { group }), and then goes to every member of the group who reads the workflow\'s workspace. Each group has `id`, `name`, `description`, `members` (the account names of its members who are active members now: a member who left stops counting), `updatedAt` and `updatedBy`. Refusals: NOT_FOUND, ACCESS_DENIED (not an active member).',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'List Organism Groups', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
        },
    },
    {
        name: 'aimeat_organism_group_save',
        description: 'Create a group of an organism, or replace it whole: its name, its description and the list of its members. The organism\'s creator or an admin does this (ACCESS_DENIED otherwise). Every name in `members` is the account name of an active member of the organism; a name that is not is refused with the names (NOT_MEMBER), so read the members first with aimeat_organism_members. An organism holds at most 200 groups (LIMIT_REACHED) and a group at most 500 members. A question step of a workspace workflow can then be put to the group. Say to the owner who will be in the group before you save it.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Save Organism Group', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            group_id: GROUP_ID,
            name: { type: 'string', required: true, description: 'The group\'s name as people read it, such as "Finance supervisors".' },
            description: { type: 'string', description: 'What the group is for.' },
            members: { type: 'array', required: true, description: 'The account names of the group\'s members, every one an active member of the organism. The whole list: it replaces the earlier one.', zod: z.array(z.string().max(100)).max(500) },
        },
    },
    {
        name: 'aimeat_organism_group_delete',
        description: 'Delete a group of an organism. The organism\'s creator or an admin does this (ACCESS_DENIED otherwise; NOT_FOUND when there is no such group). A question step of a workspace workflow that names the group then waits for a doer, and the workflow\'s owner is told. Ask the owner before you delete one.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Organism Group', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            group_id: GROUP_ID,
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
