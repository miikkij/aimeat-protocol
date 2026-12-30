/**
 * @file src/tool-catalog/definitions/organism-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_organism_groups, aimeat_organism_groups_settings, aimeat_organism_group_save and
 *   aimeat_organism_group_delete: the groups of an organism (named sets of its members, kept by hand or
 *   following the identity provider's directory) for an AI. On all three surfaces: the node's MCP
 *   endpoint (src/mcp/organism-groups.ts), the connector MCP and the CLI dispatch
 *   (src/tool-dispatch/tool-call-defs-organism-groups.ts), the last two over GET, PATCH, PUT and DELETE
 *   /v1/organisms/:id/groups[/:groupId]. One implementation: services/organism-groups/groups.ts.
 * @structure organismGroupTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.2.0 -- 2026-12-15 -- aimeat_organism_groups_settings takes detach_connection; the list names directory.connections (F-dd4309bf83).
 *   v1.1.0 -- 2026-12-05 -- aimeat_organism_groups_settings; the save takes directory_group and members is optional.
 *   v1.0.0 -- 2026-12-05 -- Initial.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

const GROUP_ID = { type: 'string', required: true, description: 'The group\'s id in the organism: a lowercase slug (letters, digits and -), such as "finance-supervisors".' } as const;

export const organismGroupTools = [
    {
        name: 'aimeat_organism_groups',
        description: 'The groups of an organism your owner is an active member of. A group is a named set of the organism\'s members, such as "Finance supervisors"; a role and an organisation unit are both just groups. A question step of a workspace workflow can be put to a group (by: { group }), and then goes to every member of the group who reads the workflow\'s workspace. Each group has `id`, `name`, `description`, `members` (the account names of its members who are active members now: a member who left stops counting), `updatedAt` and `updatedBy`. A group with `from_directory: true` follows a group of the organisation\'s identity provider (its directory, such as Entra ID or Okta): its members come from the directory and are not kept by hand, and `directory_gone: true` says the directory no longer has that group, so the group has no members. When your owner is the organism\'s creator or an admin, the answer also has `directory`: `connected` (whether an operator bound an identity provider to the organism), `connection_name`, `connections` (each bound one\'s id and name), `mode` (manual: an admin links a directory group by hand; suggest: new directory groups are suggested; auto: every directory group becomes a group), `groups` (each directory group with `members_now` and `linked_to`, the organism group that follows it) and `suggestions`. Change the mode or a suggestion with aimeat_organism_groups_settings, and link a directory group with aimeat_organism_group_save (directory_group). Refusals: NOT_FOUND, ACCESS_DENIED (not an active member).',
        caller: 'agent', othersText: 'shared',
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
        description: 'Create a group of an organism, or replace it: its name, its description, and either the list of its members (a group kept by hand) or the directory group it follows (`directory_group`, the id of a group of the organisation\'s identity provider from aimeat_organism_groups `directory.groups` or `directory.suggestions`; its members then come from the directory). The organism\'s creator or an admin does this (ACCESS_DENIED otherwise). Every name in `members` is the account name of an active member of the organism; a name that is not is refused with the names (NOT_MEMBER), so read the members first with aimeat_organism_members. Send `members` for a group that follows the directory and the save is refused (MEMBERS_FROM_DIRECTORY); leave both out to rename it, and send `directory_group: ""` to unlink it, which keeps its members now as hand-kept members (refused with AUTO_MODE while the mode is auto). Taking a suggestion is this save with its directory_group. Other refusals: NO_DIRECTORY (no identity provider is bound to the organism), NOT_FOUND (no such directory group), ALREADY_LINKED (another group follows it). An organism holds at most 200 groups (LIMIT_REACHED) and a hand-kept group at most 500 members. A question step of a workspace workflow can then be put to the group. Say to the owner who will be in the group before you save it.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Save Organism Group', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            group_id: GROUP_ID,
            name: { type: 'string', required: true, description: 'The group\'s name as people read it, such as "Finance supervisors".' },
            description: { type: 'string', description: 'What the group is for.' },
            members: { type: 'array', description: 'For a group kept by hand: the account names of the group\'s members, every one an active member of the organism. The whole list: it replaces the earlier one. Leave it out when you send directory_group, and to rename a group that follows the directory.', zod: z.array(z.string().max(100)).max(500) },
            directory_group: { type: 'string', description: 'The id of a directory group the group follows (aimeat_organism_groups, directory.groups), in place of members; "" unlinks a group that follows one.', zod: z.string().max(64) },
        },
    },
    {
        name: 'aimeat_organism_groups_settings',
        description: 'How the groups of an organism follow the groups of the organisation\'s identity provider (its directory, such as Entra ID or Okta), which an operator of this server bound to the organism. `directory_mode`: manual (the default: an admin links a directory group to a group by hand with aimeat_organism_group_save), suggest (every directory group that is neither linked nor dismissed is a suggestion, and a new one tells the creator and the admins), or auto (every directory group becomes a group that follows it, at once and whenever the directory pushes one; a hand-made group is never changed). `dismiss_suggestion` and `restore_suggestion` take a directory group id. The organism\'s creator or an admin does this (ACCESS_DENIED otherwise). `detach_connection`, sent alone, takes the id of an organisation sign-in bound to the organism (aimeat_organism_groups, directory.connections) and removes it from the organism: its sign-in and directory then add nobody more, and the people already added stay members. Only an owner of the organism does this (ACCESS_DENIED otherwise); an owner is told when an operator binds a connection to an organism the operator does not hold. Answers `directory` (as aimeat_organism_groups gives it) and `linked`, the number of groups auto made now. Refusals: NO_DIRECTORY (no identity provider is bound to the organism: a mode other than manual waits for an operator to bind one), NOT_FOUND, INVALID_INPUT. Say to the owner what the mode will do before you change it.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Organism Group Directory Settings', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            directory_mode: { type: 'string', enum: ['manual', 'suggest', 'auto'], description: 'How the organism\'s groups follow the directory: manual, suggest or auto.' },
            dismiss_suggestion: { type: 'string', description: 'The id of a directory group to dismiss as a suggestion.', zod: z.string().max(64) },
            restore_suggestion: { type: 'string', description: 'The id of a dismissed directory group to suggest again.', zod: z.string().max(64) },
            detach_connection: { type: 'string', description: 'The id of an organisation sign-in bound to the organism, to remove from it (an owner of the organism; send it alone).', zod: z.string().max(64) },
        },
    },
    {
        name: 'aimeat_organism_group_delete',
        description: 'Delete a group of an organism. The organism\'s creator or an admin does this (ACCESS_DENIED otherwise; NOT_FOUND when there is no such group). A question step of a workspace workflow that names the group then waits for a doer, and the workflow\'s owner is told. Delete one when your owner\'s request or your task covers it; otherwise ask first.',
        caller: 'agent', othersText: 'none',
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
