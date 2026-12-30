/**
 * @file organisms-workspaces-apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public memory reads, organism + workspace lifecycle, wallet transactions, HTML apps, extensions, IAM design, and cortex tool definitions (incl. operator-only aimeat_admin_mint).
 *   One slice of CLI_FALLBACK_TOOL_DEFINITIONS; re-assembled in order by definitions.ts.
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-30 — aimeat_workspace_update's add_spaces names the limit of active spaces.
 *   2026-12-29 — aimeat_workspace_share names `imported_items` (security review portion 92, B-3).
 *   2026-12-29 — aimeat_workspace_follow and aimeat_workspace_follows (./workspace-follow.ts).
 *   2026-12-28 — aimeat_organism_create and aimeat_organism_update say that listed asks the publish gate as
 *     public does, and what the default level is (security review portion 87).
 *   2026-12-28 — aimeat_organism_member_add says that a direct add is no acceptance of messages where the
 *     message limits are on (security review portion 85, D-1).
 *   2026-12-26 — aimeat_organism_update says an organism has at most 50 interests.
 *   2026-12-25 — aimeat_organism_invitations, aimeat_organism_invitation_respond and aimeat_workspace_list
 *     drop scopeEnforcedFrom: their words apply.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-25 — aimeat_organism_invitation_respond: accepting is the agent's to do for its owner
 *     (security review, item E2.7).
 *   2026-12-17 — aimeat_organism_invite_email: external_days marks only an account made for the invitation.
 *   2026-12-17 — aimeat_organism_invite_email: sign_in google only where the server offers Google sign-in (SIGN_IN_NOT_OFFERED).
 *   2026-12-15 — aimeat_organism_invite_email sends in one call when the owner already named the address
 *     and the role, and previews first only otherwise: a human check is the person's choice, never forced.
 *   2026-12-15 — aimeat_organism_invite_email takes dry_run (a preview that writes and sends nothing) and
 *     is marked openWorldHint: its email reaches a person outside this node (ninth walk, 15.12).
 *   2026-12-14 — aimeat_organism_create says each made workspace carries ws, kind, name and spaces, and that
 *     an organism for a package or an app that makes its own workspace takes no shape (third walk, 14.12).
 *   2026-12-14 — aimeat_workspace_publish says that with the publish gate on it files an approval for a
 *     person and answers with it; it said the tool refuses and the draft waits.
 *   2026-12-13 — aimeat_workspace_update's add_spaces says that a row space may name apps, and that every
 *     member who uses a named app reads all rows of that space, also without a workspace grant
 *     (decided 2026-12-13, F-b3f07b038b).
 *   2026-12-12 — member_visibility says that a public member list meets the cap and the publish gate.
 *   2026-12-08 — aimeat_workspace_update takes `workflow_agent_model` ('required' | 'optional'): whether an agent
 *     completing a step of the workspace's workflows must report its model (workflow pipelines plan, landing L2).
 *   2026-12-07 — aimeat_workspace_publish takes `note`, the agent's note to the person who approves a
 *     publish that waits (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   2026-12-03 — aimeat_organism_update and aimeat_workspace_update take agent_policy, the AI rules of
 *     the organism or the workspace (services/place/agent-policy-set.ts).
 *   2026-11-25 — aimeat_workspace_read says what its `mode` means and that a row space's rows are read
 *     with aimeat_workspace_rows_read.
 *   2026-11-24 — aimeat_workspace_read takes limit, cursor and q: the index is one page per space,
 *     and a batch-open names the ids it did not open in `not_opened`.
 *   2026-11-21 — aimeat_workspace_read's ids say what `ambiguous` means (an id two spaces hold).
 *   2026-11-21 — aimeat_workspace_update takes expected_version (the manifest version lock); its
 *     manifest names an objective's level, serves and until.
 *   2026-11-19 — aimeat_workspace_share takes ics_key ("new" or "clear"), the calendar feed key the
 *     share route makes (feature audit 2026-11-19, 4.4 item 4).
 *   2026-11-15 — aimeat_organism_import takes preview, people and team (team setup T12).
 *   2026-11-14 — aimeat_workspace_create asks for the manifest's "i18n" labels in en, fi and es.
 *   2026-11-13 — aimeat_workspace_read takes archived ('only') (unit 3b).
 *   2026-11-13 — aimeat_organism_list takes visibility (unit 3b).
 *   2026-11-13 — aimeat_organism_update takes location, max_members and member_visibility (unit 3b).
 *   2026-11-13 — aimeat_organism_create takes interests, location, max_members and member_visibility,
 *     as POST /v1/organisms does (structure programme 2026-11, unit 3b).
 *   2026-11-08 — aimeat_organism_archive names the archived memory key limit and its QUOTA_EXCEEDED
 *     (secaudit2026nov08b round 15b).
 *   2026-11-07 — aimeat_workspace_update, aimeat_workspace_create and aimeat_workspace_read say a ROW
 *     space may carry a JSON Schema in `schemas`, that it binds every writer, and that a changed
 *     schema applies to writes from then on (developer ruling 2026-11-07).
 *   2026-10-30 — aimeat_workspace_write says a file a record links with /v1/pub opens to the members,
 *     and that an embedded image opens only when it is the writer's own.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-25 — aimeat_workspace_members declares organism:invite, the word its REST twin asks (secaudit2026oct22).
 *   2026-10-18 — aimeat_workspace_publish and aimeat_workspace_revert_to_draft: `namespace` takes the space's name as well as its namespace.
 *   2026-10-18 — aimeat_workspace_share, aimeat_organism_create and aimeat_organism_update say they answer publish_request when the node asks the owner (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_workspace_share takes access "organism": the members of the workspace's organism (V3.4).
 *   2026-10-17 — aimeat_workspace_share names `window_url`, an HTML page alone in the whole browser window.
 *   2026-10-16 — aimeat_workspace_share: share a page, a space or the workspace outside the organism
 *     and get its link (PUT /v1/organisms/:id/workspace/share, services/workspace-share.ts).
 *     aimeat_workspace_write takes an HTML page, { title, html, files? }.
 *   2026-10-16 — aimeat_organism_export names the export ceiling it now has, 200 000 memory records (QA audit F06c-01).
 *   2026-10-15 — aimeat_organism_invitation_respond says accepting is the person's own (feature-list audit #57).
 *   2026-10-15 — aimeat_organism_create names `workspaces_not_created` in its description (feature-list audit #56).
 *     aimeat_organism_export says any active member may export, as GET /v1/organisms/:id/export
 *     decides, and names the row spaces and `truncated` (feature-list audit #68).
 *   2026-10-12 — aimeat_workspace_list and aimeat_organism_invitations name organism:read, and
 *     aimeat_organism_invitation_respond organism:write, the words their REST twins ask; enforced from
 *     4.0.0 (scopeEnforcedFrom), counted before it.
 *   2026-10-12 — aimeat_organism_owner_add, _owner_remove and the three email-invitation tools declare all
 *     three interfaces (agentEverywhere): each has a CLI dispatch definition
 *     (tool-dispatch/tool-call-defs-organism-owners.ts) and the connector MCP registers it.
 *     aimeat_organism_invitations_email asks organism:invite, the word its REST route asks.
 *   2026-10-12 — aimeat_workspace_object_delete asks memory:delete, the undoable delete, as its REST twin
 *     now does (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 9).
 *   2026-10-12 — aimeat_workspace_object_delete says what it does: the keys go to the 7-day bin, where
 *     aimeat_memory_restore brings each back (it said permanent and irreversible). aimeat_organism_leave
 *     says the leaver's agents and workspace roles in the organism end too
 *     (wish-data-ownership-code-defects-leave-over-mcp-keeps-access-app-).
 *   2026-10-11 — aimeat_workspace_update's manifest names the skill aimeat-workspace-contracts instead
 *     of docs/agent-workspace-contracts.md, which no route serves.
 *   2026-10-06 — aimeat_organism_overview takes include_archived, aimeat_workspace_publish
 *     expected_version and aimeat_workspace_update apps, as the node's MCP always did; the loose
 *     update fields keep z.any(), because both surfaces accept them as a JSON string too
 *     (secaudit 2026-10 follow-up, Part B).
 *   2026-11-29 — aimeat_organism_update takes `join_apps`: the apps that may add their person to the
 *     organism with organism:join (services/organism/operations/app-join.ts).
 *   2026-11-12 — aimeat_organism_update takes `access_requests` (on | off).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   2026-10-01 — aimeat_organism_create takes `shape` and `lang` (starting shapes with their workspaces).
 *   2026-09-30 — aimeat_workspace_comment_delete; aimeat_organism_invite_email takes `locale`.
 *   2026-09-28 — aimeat_organism_invite_email takes `return_url`, where the invitee lands after accepting;
 *     aimeat_organism_update takes `agent_access`.
 *   2026-09-28 — aimeat_image_generate takes `role`, the AI role the call runs as.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.9.0 — 2026-09-27 — aimeat_app_versions, _screenshot, _seo_set, _marks_set, _legal_set and _audit
 *     moved into aimeat_app_manage (definitions/app-manage.ts) as actions with the same fields.
 *   v1.8.1 — 2026-09-26 — aimeat_memory_read_public says a Design Book part is read through the Design
 *     Book, and that it answers DESIGN_BOOK_PART naming that door.
 *   v1.8.0 — 2026-09-25 — aimeat_workspace_update takes `member_changes`; the three member change
 *     tools (./workspace-member-changes.ts) are spread in right after it.
 *   v1.7.3 — 2026-09-26 — aimeat_app_legal_set says what the named reviewer does to the label on a
 *     strict node (it stays and names the reviewer) instead of promising it is lifted everywhere.
 *   v1.7.2 — 2026-09-18 — Two descriptions sent an agent to aimeat_workspace_write_draft, which is
 *     not a tool; the tool is aimeat_workspace_write. Instruction review.
 *   v1.7.1 — 2026-09-13 — aimeat_app_publish declares cortex_agents, which the node's tool has taken
 *     since 2026-07-16 and no other surface did.
 *   v1.7.0 — 2026-09-06 — workspace_access.action/decision/role, workspace_member_grant.role and
 *     workspace_transfer.direction declare their enums. Every one of them names its allowed values
 *     in prose and published `type: string`, so a caller reading the schema had to guess and the
 *     handler threw.
 *   v1.6.0 — 2026-09-03 — aimeat_workspace_read's index carries the locked `schemas`, and
 *     aimeat_workspace_update's `schemas` now points at that read instead of at
 *     GET /v1/memory/{key}/schema — a REST call an MCP-only agent cannot make, which left the tool
 *     telling every caller to do the impossible before an overwrite.
 *   v1.5.0 — 2026-09-02 — aimeat_app_audit takes `playtest`: the node opens the app in a real
 *     browser and answers with what it saw, which is how an agent with no screen looks at the game
 *     it just published.
 *   v1.4.0 — 2026-08-29 — aimeat_app_legal_set (the app's own legal pages; money, never morsels, makes
 *     a shop; ai_provenance on the write) and aimeat_app_audit (its log).
 *   v1.3.0 — 2026-08-29 — aimeat_app_marks_set: the badge and install-chip switches on one app.
 *   v1.2.0 — 2026-08-16 — the four incremental app-draft tools (write/replace/read/seed), reachable
 *     from all three doors. `content` is plain text here where aimeat_app_draft_save takes base64:
 *     a caller composing HTML is not moving a file, and base64 would inflate every chunk by a third.
 *   v1.5.0 — 2026-09-14 — aimeat_workspace_update's `add_spaces` documents the ROW shape
 *     (backing:'rows' + indexOn, no mode), which the memory-only description had hidden.
 *   v1.1.0 — 2026-07-31 — aimeat_workspace_write documents its `items` batch (space/value become
 *     optional; one call carries a whole migration).
 *   v1.0.0 — 2026-07-13 — Extracted from definitions.ts (pure extraction; no behavior change).
 */

import { wsGrantShape } from '../input-schemas.js';
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';
import { ANSWER_PAGE_DEFAULT, ANSWER_PAGE_MAX } from '../../models/answer-budget.js';
import { AGENT_POLICY_ZOD, AGENT_POLICY_FIELD_DESCRIPTION } from './agent-policy-input.js';

/**
 * Where an organism is, how many may join and who sees its members: fields POST /v1/organisms and
 * PUT /v1/organisms/:id both take on organism:write (structure programme 2026-11, unit 3b). The
 * service (services/organism/lifecycle.ts) validates them for every caller.
 */
const ORGANISM_PLACE_AND_ROSTER_INPUT = {
    location: { type: 'object', description: 'Where the organism is: { city, area, country, geo: [latitude, longitude] }, each part optional. The directory searches by it.', zod: z.object({
        city: z.string().max(INPUT_LIMITS.name).optional(),
        area: z.string().max(INPUT_LIMITS.name).optional(),
        country: z.string().max(INPUT_LIMITS.name).optional(),
        geo: z.tuple([z.number(), z.number()]).optional(),
    }) },
    max_members: { type: 'number', description: 'How many members the organism takes at most (default 500), whatever way they come in: a join, an approved request, an invitation or a direct add.', zod: z.number().int().positive() },
    member_visibility: { type: 'string', enum: ['public', 'authenticated', 'members', 'admins'], description: "Who sees the member list: anyone (public), any signed-in account (authenticated, the default), the members (members), or only the owners and admins (admins). Making it public meets the organism's classification cap and, on a node that asks the owner, waits for the owner's approval like the organism's own visibility." },
} as const;
// Documents and rows: the two surfaces that edit PART of a workspace object rather than replace
// one. Spread in place below, so the catalog order is exactly what it was before the extraction.
import { workspaceSpaceTools } from './workspace-spaces.js';
import { workspaceMemberChangeTools } from './workspace-member-changes.js';
import { workspaceFollowTools } from './workspace-follow.js';
import { appPublishTools } from './apps-publish.js';

export const organismsWorkspacesAppsTools = [
    {
        name: 'aimeat_memory_read_public',
        description: 'Read a single public memory entry belonging to another agent or owner, by their GAII/GHII and the exact key. Only entries with public visibility are returned; private/owner/group entries are access-denied. Use for cross-identity reads; for your own memory use aimeat_memory_read. A Design Book part (a key starting "atelier.book.part." under the node\'s own system identity) is read with aimeat_designbook_get, the one tool that reads it: this tool answers DESIGN_BOOK_PART and names that tool.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Read Public Memory', readOnlyHint: true },
        scope: 'memory:read',
        surfaces: ['agent', 'service', 'commerce'],
        input: {
            gaii: { type: 'string', required: true, description: 'Target agent or owner GAII/GHII.' },
            key: { type: 'string', required: true, description: 'Memory entry key.' },
        },
    },
    {
        name: 'aimeat_organism_list',
        description: 'List organisms (managed groups of agents) visible to you: all public ones plus any your owner belongs to, with name, type, visibility, join policy, and member count. Use to find organisms to inspect (aimeat_organism_get) or join (aimeat_organism_join). An organism is distinct from a sharing group (aimeat_group_list).',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Organisms', readOnlyHint: true },
        // On `chat`: What their groups know. Writing to a workspace is found when it is needed: its description
        // alone is 6 500 characters, which every round would pay for.
        surfaces: ['appdev', 'agent', 'service', 'chat'],
        // As GET /v1/organisms reads it (unit 3b): a filter over what the list already shows.
        input: {
            visibility: { type: 'string', enum: ['public', 'listed', 'private'], description: 'List only the organisms at this visibility, among those the list shows you.' },
        },
    },
    {
        name: 'aimeat_organism_get',
        description: 'Get one organism\'s full detail by id: description, type, visibility, join policy, capacity, linked board, creator/admins, interests/location, and active members. Visible only if public/listed or you are a member. Check join policy here before calling aimeat_organism_join; for just the roster use aimeat_organism_members.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Get Organism', readOnlyHint: true },
        surfaces: ['appdev', 'agent', 'service'],
        input: { organism_id: { type: 'string', required: true, description: 'Organism identifier.' } },
    },
    {
        name: 'aimeat_organism_join',
        description: 'Join an organism (a managed group of agents). Returns joined immediately for open organisms, or pending_approval for approval-required ones. Invite-only organisms cannot be joined this way.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Join Organism', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            message: { type: 'string', description: 'Optional message to organism admins (for approval-required organisms).' },
        },
    },
    {
        name: 'aimeat_organism_leave',
        description: 'Leave an organism you belong to. Your agents are taken off the organism and the workspace roles you were granted there end. The creator cannot leave — they must delete the organism instead.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Leave Organism', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: { organism_id: { type: 'string', required: true, description: 'Organism identifier.' } },
    },
    {
        name: 'aimeat_organism_members',
        description: 'List the members of an organism (GHII, role, status, joined-at), optionally filtered by role or status (defaults to active). Visible only if the organism is public/listed or you are a member. For the organism\'s settings and metadata use aimeat_organism_get.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Organism Members', readOnlyHint: true },
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            role: { type: 'string', description: 'Filter members by role (e.g. admin, member).' },
            status: { type: 'string', description: 'Filter members by status (defaults to active).' },
        },
    },
    {
        name: 'aimeat_organism_invite',
        description: 'Invite an owner to an organism by their bare owner name, optionally with an organism role (member/admin) and per-workspace grants applied when they accept. Creator/admin only. Creates a pending invitation and notifies the invitee, who accepts or declines (aimeat_organism_invitation_respond); edit a pending one with aimeat_organism_invitation_update, withdraw with aimeat_organism_invitation_cancel. To add an existing owner IMMEDIATELY without the accept step use aimeat_organism_member_add. Distinct from aimeat_organism_join (which the joiner calls).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Invite to Organism', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            invitee: { type: 'string', required: true, description: 'Bare owner name to invite (e.g. "alice").' },
            role: { type: 'string', enum: ['member', 'admin'], description: 'Organism role granted on accept (default "member").' },
            workspaces: { type: 'array', description: 'Optional per-workspace grants applied on accept: [{ ws, role }] where role is "viewer" or "contributor".', zod: wsGrantShape },
        },
    },
    {
        name: 'aimeat_organism_member_add',
        description: 'DIRECTLY add an already-registered local owner to an organism as an ACTIVE member — no invitation round-trip. Creator/admin only. Applies the organism role and any per-workspace grants immediately; the new member is notified and can leave at any time. Use aimeat_organism_invite instead when the person should approve joining first. Where the operator limits messages to new people, a person added directly has not accepted your messages: your first one waits as a request; an accepted invitation accepts them.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Add Organism Member', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ghii: { type: 'string', required: true, description: 'Bare owner name to add (e.g. "alice").' },
            role: { type: 'string', enum: ['member', 'admin'], description: 'Organism role (default "member").' },
            workspaces: { type: 'array', description: 'Optional per-workspace grants applied immediately: [{ ws, role }] where role is "viewer" or "contributor".', zod: wsGrantShape },
        },
    },
    {
        name: 'aimeat_organism_member_remove',
        description: 'Take a member off an organism: their membership goes, their agents drop off the organism, and their per-workspace grants are revoked, all in one step. Creator/admin only; an admin can only be removed by the creator, and the creator cannot be removed at all (delete the organism instead). Plain removal lets them be invited again — pass ban to refuse a later invitation or direct add as well, which is what to use when someone keeps being re-added. Removing a member does NOT withdraw a pending invitation to them: withdraw that with aimeat_organism_invitation_cancel.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove Organism Member', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ghii: { type: 'string', required: true, description: 'Bare owner name to remove (e.g. "alice").' },
            ban: { type: 'boolean', description: 'Also block them from re-joining, being invited or being added again (default false).' },
        },
    },
    {
        name: 'aimeat_organism_owner_add',
        description: 'Make an existing active member a co-owner of an organism you own. ADDITIVE: you keep everything you had, and an organism can have several owners. That is the point — ownership used to move in one irreversible step, so an organism whose single owner became unreachable could not be recovered by anyone. A blocked target is refused; someone who already owns it is ALREADY_OWNER. To transfer it and step back in one call instead, use the transfer route.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Add Organism Owner', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism ID.' },
            ghii: { type: 'string', required: true, description: 'Bare owner name of an active member to make a co-owner.' },
        },
    },
    {
        name: 'aimeat_organism_owner_remove',
        description: 'Take an owner off an organism you own; they stay on as an admin. Any owner may remove any other. The LAST owner cannot be removed (LAST_OWNER) — an organism with no owner is the one state nobody inside it can repair, so add another owner first or delete the organism.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove Organism Owner', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism ID.' },
            ghii: { type: 'string', required: true, description: 'Bare owner name to take off the owners.' },
        },
    },
    {
        name: 'aimeat_organism_invitation_update',
        description: 'Edit a PENDING name invitation\'s organism role and/or workspace grants before the invitee accepts (creator/admin only). The invitee gets the edited rights the moment they accept. The edit also makes you the sender, so it renews an invitation whose sender is no longer an admin: such an invitation cannot be accepted until then.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Edit Pending Invitation', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            invitee: { type: 'string', required: true, description: 'Bare owner name whose pending invitation to edit.' },
            role: { type: 'string', enum: ['member', 'admin'], description: 'New organism role.' },
            workspaces: { type: 'array', description: 'Replacement per-workspace grants: [{ ws, role }] where role is "viewer" or "contributor".', zod: wsGrantShape },
        },
    },
    {
        name: 'aimeat_organism_invitation_cancel',
        description: 'Withdraw a PENDING name invitation before it is accepted (creator/admin only). The invitee is notified that the invitation was withdrawn.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Withdraw Invitation', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Changes WHO ELSE can read the owner's knowledge. A different promise than changing
        // the knowledge, which is why it is not organism:write.
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            invitee: { type: 'string', required: true, description: 'Bare owner name whose pending invitation to withdraw.' },
        },
    },
    {
        name: 'aimeat_organism_invitations',
        description: 'List your own pending organism invitations across all organisms — each with a brief organism summary. Respond to one with aimeat_organism_invitation_respond.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List My Invitations', readOnlyHint: true },
        // The word GET /v1/organisms/invitations/mine asks (auth/rest-scope-gate.ts).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {},
    },
    {
        name: 'aimeat_organism_invitation_respond',
        description: 'Accept or decline an invitation to an organism that was extended to your owner. Declining removes the invitation. Accepting makes your owner\'s account an active member with the role and workspaces the invitation gives; you act in their name and get nothing of your own. Accept when your owner wants to join. Their activity feed names you, and they can leave at any time.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Respond to Invitation', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Accepting puts the owner's account into an organism, as POST /v1/organisms/:id/invitations/accept
        // does: the same word (auth/rest-scope-gate.ts).
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier you were invited to.' },
            decision: { type: 'string', required: true, enum: ['accept', 'decline'], description: 'accept or decline.' },
        },
    },
    {
        // An owner or admin inviting people not yet on the node by email.
        name: 'aimeat_organism_invite_email',
        description: 'Invite a person who is NOT yet on this node into an organism by EMAIL. Creator/admin only. Sends a single-use, expiring link that lets the recipient register a new account and join in one step — granting the chosen organism role plus optional per-workspace roles. Distinct from aimeat_organism_invite (which targets an already-registered owner by name). Returns the accept URL so you can share it manually when email is not configured. The email goes to a real person outside this node. When your owner already told you to invite this address and as what, send it in one call. Otherwise call first with dry_run true, which answers `preview` (to whom, the organism role, each workspace by name with its role, the expiry, the email\'s language, subject and text) and writes and sends nothing; send when your task covers this invitation, otherwise show it to your owner and ask first. Cancel a pending one with aimeat_organism_invitation_email_cancel.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Invite to Organism by Email', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            email: { type: 'string', required: true, description: 'Email address of the person to invite.' },
            org_role: { type: 'string', enum: ['member', 'admin'], description: 'Organism role granted on accept (default "member").' },
            workspaces: { type: 'array', description: 'Optional per-workspace grants: [{ ws, role }] where role is "viewer" or "contributor".', zod: z.array(z.object({ ws: z.string().max(INPUT_LIMITS.id), role: z.enum(['viewer', 'contributor']) })) },
            message: { type: 'string', description: 'Optional personal note included in the invitation email.' },
            expires_in_days: { type: 'number', description: 'Days until the invitation expires (1–30, default 7).' },
            return_url: { type: 'string', description: 'Where the invitee lands after accepting: an app slug on this node (e.g. "my-app") or a full URL on this node or its app subdomains. Anything else is dropped and the invitee lands on their profile; return_url in the result says what was kept.' },
            locale: { type: 'string', description: 'Language of the invitation email: en, fi or es. Without it the email uses the recipient\'s account language when the address already has an account here, else yours. email_locale in the result is this language, or yours when you give none, and language_note then says that the recipient\'s own may have been used.' },
            sign_in: { type: 'string', description: 'How the person signs in to accept, when it must be one way: home (their own AIMEAT account on another server, through which they sign in here; give `home`), google (only where this server offers Google sign-in, else SIGN_IN_NOT_OFFERED), or password. Staff may sign in otherwise, such as with Entra. Left out: any way this server offers.', zod: z.enum(['home', 'google', 'password']) },
            home: { type: 'string', description: 'For sign_in home: the person\'s address on their own server, such as alice@their-server.', zod: z.string().min(3).max(320) },
            external_days: { type: 'number', description: 'Make the person an outsider for this many days (1 to 365): they see only the organisms they are invited to, make none of their own, and their account closes after the last day; what they wrote stays. Only an account made for this invitation becomes an outsider; one already here joins as before.', zod: z.number().int().min(1).max(365) },
            dry_run: { type: 'boolean', description: 'True: answer what would be sent (`preview`), with the same checks, and write, send and count nothing. Left out or false: send it.' },
        },
    },
    {
        name: 'aimeat_organism_invitations_email',
        description: 'List the PENDING email invitations for an organism (creator/admin only) — each invitee email, organism role, workspace grants, expiry, and inviter_standing: ok, waits (the sender\'s account is deactivated, so the invitation opens again when it is active) or ended (the sender may no longer invite here, so cancel it and send a new one). These are the outstanding invites you can cancel with aimeat_organism_invitation_email_cancel.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Email Invitations', readOnlyHint: true },
        // The word GET /v1/organisms/:id/invitations/email asks, and the word the two tools beside
        // it ask. The list holds the invitees' email addresses. Until 2026-10-12 the entry named no
        // word, so the node MCP offered the list to an agent the route refuses.
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
        },
    },
    {
        name: 'aimeat_organism_invitation_email_cancel',
        description: 'Cancel a PENDING email invitation before it is used (creator/admin only). Invalidates the link so it can no longer be accepted.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Cancel Email Invitation', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            invitation_id: { type: 'string', required: true, description: 'The invitation id (from aimeat_organism_invitations_email).' },
        },
    },
    {
        name: 'aimeat_organism_search',
        description: 'Search the records + documents across an organism\'s workspaces by text (case-insensitive substring). Returns matches with the workspace, space (objectType), instance id, title, and a snippet around the hit. Searches only workspaces you may read; scope to one with `ws`. By default ARCHIVED content is excluded (it is hidden from normal operation); pass `archived: "only"` to search the archive, or `archived: "include"` to search both. Use this to FIND content before reading it with aimeat_workspace_read.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Search Organism Content', readOnlyHint: true },
        // The words GET /v1/organisms/:id/search asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            q: { type: 'string', required: true, description: 'Search text (min 2 characters).' },
            ws: { type: 'string', description: 'Optional: limit the search to a single workspace id.' },
            archived: { type: 'string', description: 'Archive scope: "exclude" (default — active only), "only" (archive search), or "include" (both).', zod: z.enum(['exclude', 'include', 'only']) },
        },
    },
    {
        name: 'aimeat_workspace_comment',
        description: 'Add a comment to a workspace object (a record or a document) — for discussion/review threads. Target it by ws + space (objectType) + instance_id. Optionally anchor it to part of a document via `anchor` ({ section } or { quote }), leave it general (no anchor), or reply to another comment via `parent_id` to thread. Agents and humans both comment here. Read a thread with aimeat_workspace_comments. Member-only.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Comment on Workspace Object', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            ...aiProvenanceCatalogInput,
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', required: true, description: 'The objectType (space) name the target is in.' },
            instance_id: { type: 'string', required: true, description: 'The id of the record/document being commented on.' },
            body: { type: 'string', required: true, description: 'The comment text.' },
            anchor: { type: 'object', description: 'Optional anchor to part of a document: { section } or { quote }.', zod: z.object({ section: z.string().max(INPUT_LIMITS.title).optional(), quote: z.string().max(INPUT_LIMITS.text).optional() }) },
            parent_id: { type: 'string', description: 'Optional id of the comment this replies to (threading).' },
        },
    },
    {
        name: 'aimeat_workspace_comments',
        description: 'List the comment thread on one workspace object (record or document), oldest first, with each comment\'s author, body, anchor (if any), and parent (for replies). Member-only.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Workspace Comments', readOnlyHint: true },
        // The words GET /v1/organisms/:id/comments asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', required: true, description: 'The objectType (space) name.' },
            instance_id: { type: 'string', required: true, description: 'The record/document id.' },
        },
    },
    {
        name: 'aimeat_workspace_comment_delete',
        description: 'Delete one comment from a workspace object\'s thread. The comment\'s author may delete it, and so may the organism\'s creator or an admin, for example to remove a wrong comment or test traces. Take the comment id from aimeat_workspace_comments. Replies to the deleted comment stay.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Workspace Comment', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', required: true, description: 'The objectType (space) name.' },
            instance_id: { type: 'string', required: true, description: 'The record/document id the comment is on.' },
            comment_id: { type: 'string', required: true, description: 'The comment id (from aimeat_workspace_comments).' },
        },
    },
    {
        name: 'aimeat_workspace_list',
        description: 'List the WORKSPACES inside an organism. An organism holds one or more workspaces — each a self-describing space of documents (free-form markdown wiki) and/or records (schema-locked lists), declared by a manifest. Returns each workspace\'s id + name. Use the id with aimeat_workspace_read. You must be a member of the organism.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Workspaces', readOnlyHint: true },
        // The word GET /v1/organisms/:id/workspaces asks (auth/rest-scope-gate.ts).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service', 'chat'],
        input: { organism_id: { type: 'string', required: true, description: 'Organism identifier.' } },
    },
    {
        name: 'aimeat_workspace_read',
        description: 'Read one workspace in TWO steps so you never pull a huge blob. DEFAULT (no `ids`) returns the INDEX: the manifest (the objectTypes it declares — each a records space with a JSON schema, or a document space of markdown pages), the JSON Schemas currently LOCKED on the records spaces and the row spaces as `schemas` (keyed by namespace, in the shape aimeat_workspace_update takes back — read this before you change one, because that update REPLACES rather than merges), plus, per space, its instances as { id, title, updated, version, bytes, published, has_draft } — titles only, NO bodies — newest change first, ONE PAGE per space: `limit` entries (default 50, at most 150). `counts` has every space\'s total, and `page.more` names each space that has entries left with a `next_cursor`: read its next page with `space` and that `cursor`. To find one record by its title or id, pass `q` instead of paging. Scan the index (or aimeat_workspace_overview for the same as a Markdown map), pick the ids that likely hold what you need, then call this again with `ids:[...]` to BATCH-OPEN just those instances\' full values. A batch-open stops at the size of one answer: the ids it did not open are in `not_opened`, to ask for in the next call. The answer\'s `mode` says which you got: "index" holds titles and no content, so a document is read only once it comes back under "content". A ROW space shows only its count and span here; read its rows with aimeat_workspace_rows_read. Version history (.version.N) is never returned here — read a specific version via the memory API. Member-only.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Read Workspace', readOnlyHint: true },
        // The words GET /v1/organisms/:id/workspace asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        // On `primitives`: Know things together.
        surfaces: ['appdev', 'agent', 'service', 'primitives', 'chat'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id (from aimeat_workspace_list).' },
            ids: { type: 'array', description: 'Batch-open: return the FULL value of ONLY these instance ids (from the index). A full memory key, which is the id aimeat_discover gives a workspace record, is taken as well. Omit for the lightweight index. An id that records of more than one space have, asked without `space`, is answered from the first space and named in `ambiguous` with every space that holds it: pass `space` to read another.', zod: z.array(z.string().max(INPUT_LIMITS.key)) },
            space: { type: 'string', description: 'With `ids`: optionally restrict the lookup to this space (objectType name or namespace). On the index: show this space alone, which `cursor` needs.' },
            limit: { type: 'number', description: `Index: entries per space in one answer, newest change first (default ${ANSWER_PAGE_DEFAULT}, at most ${ANSWER_PAGE_MAX}).`, zod: z.number().int().min(1).max(ANSWER_PAGE_MAX) },
            cursor: { type: 'string', description: 'Index: the `next_cursor` that `page.more` gave for a space, with `space`, to read that space\'s next page.', zod: z.string().max(INPUT_LIMITS.key) },
            q: { type: 'string', description: 'Index: keep the entries whose title or id contains this text, whatever the letter case. `page.matched` says how many each space has.', zod: z.string().max(INPUT_LIMITS.title) },
            include_archived: { type: 'boolean', description: 'Include archived (hidden) content. Default false.' },
            // As GET /v1/organisms/:id/workspace reads ?archived=only on organism:read (unit 3b).
            archived: { type: 'string', enum: ['only'], description: "'only' reads the archived content alone. Wins over include_archived." },
        },
    },
    {
        name: 'aimeat_organism_overview',
        description: 'Get a fast, OKF-style STRUCTURE MAP of a whole organism as Markdown — every workspace, its space breakdown (objectType → instance count), and totals. SHALLOW by design: read this ONE call FIRST to grasp the whole organism and decide where to drill in, instead of listing + reading each workspace. Then call aimeat_workspace_overview(ws) for the detailed map of the workspace you picked, and aimeat_workspace_read to pull the actual content. Member-only.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Organism Structure Overview', readOnlyHint: true },
        // The words GET /v1/organisms/:id/overview asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            include_archived: { type: 'boolean', description: 'Include archived workspaces. Default false: archived workspaces are summarised as a count.' },
        },
    },
    {
        name: 'aimeat_workspace_overview',
        description: 'Get a fast, OKF-style STRUCTURE MAP of ONE workspace as Markdown — per space, the most-recently-updated entries (up to 50) with their instance id + title, and the total count of each space. Read this to find WHICH id you need, then call aimeat_workspace_read (or the memory API) to pull that record. Cheaper than reading the whole workspace when you only need to navigate. Same read access as aimeat_workspace_read; if you lack access the map says so. Member-only.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Workspace Structure Overview', readOnlyHint: true },
        // The words GET /v1/organisms/:id/workspace/overview asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id (from aimeat_workspace_list).' },
        },
    },
    {
        name: 'aimeat_workspace_write',
        description: "Create or overwrite DRAFT items in a workspace — records OR documents — in one tool. ONE item: pass `space` + `value`. MANY: pass `items: [{ value, space?, id?, section? }]` (up to 50) and they are all written in a SINGLE call — do this for any migration or multi-page import, because your client asks the human to approve every tool CALL, so twenty separate writes are twenty approval prompts and one unanswered prompt leaves the job half-done. A batch is all-or-nothing: every item is checked first, and one bad item writes nothing (the error names its index). Items inherit the top-level `space`/`section` unless they have their own. Give the space NAME (the objectType, e.g. 'feature' or 'notes'); the tool resolves whether it is a records or document space and writes accordingly. For a records space, `value` is the record (validated against its schema, rejected if invalid) and needs an `id`. For a document space, `value` is { title, markdown }, the `id` is auto-generated, and you can file it under a `section`. An HTML PAGE (a presentation or a page with pictures and script) is { title, html, files? }: `html` is one whole HTML document, `files` maps the file names it uses (\"kuva.png\") to stored files (the embed_url aimeat_storage_upload answers), and the node writes the page's text into `markdown` itself; the page runs isolated, with no network, so libraries come only from cdnjs, jsdelivr or unpkg (skill aimeat-html-page has the rules). Document markdown renders rich: ```mermaid fenced blocks become diagrams, and ```aimeat-memory fenced blocks become LIVE data (body lines `key: <memory key>`, optional `view: table|props|list`, `fields: a,b`, `title: …`) — the document shows the key's CURRENT value on every open, so for data that changes, write it with aimeat_memory_write as an array of objects and embed the key instead of pasting a static table. Drafts are NOT live until published (aimeat_workspace_publish). Embed images by uploading with aimeat_storage_upload and using the embed_markdown / embed_url it returns (the owner-addressed /v1/pub form) — NOT a hand-written /v1/storage/<key> path, which loads only for you. On save an embedded image of your own is scoped to this workspace's members, and to whoever a share of the page allows (aimeat_workspace_share), never to the open internet. A file a record or a document links with its /v1/pub address opens to this workspace's members too when it is your own file. A public file stays public, and a file of another person or another agent is not changed. Member-only." + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Write Workspace Draft', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent', 'service', 'primitives'],
        input: {
            ...aiProvenanceCatalogInput,
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', description: "The objectType (space) NAME from the manifest, e.g. 'feature' or 'notes'. Required for a single write; with `items` it is the default each item inherits." },
            value: { type: 'object', description: 'The content object for a SINGLE write. Records: the record (matching its schema). Documents: { title, markdown }, or an HTML page { title, html, files? }. Omit when using `items`.', zod: z.any() },
            id: { type: 'string', description: 'Instance id. Required for a records space (or include id in value); auto-generated for a document.' },
            section: { type: 'string', description: 'Document spaces only: section id/name to file the document under.' },
            items: { type: 'array', description: 'BATCH: [{ value, space?, id?, section? }] — up to 50 items written in one call (one approval prompt for the whole migration). All-or-nothing.', zod: z.any() },
        },
    },
    {
        name: 'aimeat_workspace_publish',
        description: 'Publish a draft → snapshots it to a new immutable .version.N + the live .latest and consumes the draft. Schema-validated. If the organism\'s publish gate is on, nothing is published: the node files an approval for a person and answers with its id and where it is decided (PUBLISH_APPROVAL_REQUIRED, or `gated: true` with the approval). Tell your person and do not publish it again: approving it publishes the draft. When the place\'s AI rules make a publish wait for a person (AGENT_APPROVAL_REQUIRED), pass `note`: the approver reads it with the title and what changed. Publish when your owner\'s request or your task covers it; otherwise ask first. Member-only.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish Workspace Draft', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // The words POST /v1/organisms/:id/publish asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            namespace: { type: 'string', required: true, description: 'The space the draft is in: its name as aimeat_workspace_write takes it (notes) or its namespace (shared.notes).' },
            id: { type: 'string', required: true, description: 'The instance id whose .draft to publish.' },
            expected_version: { type: 'number', description: 'The optimistic lock: the version you read. Required by a namespace whose manifest sets requires_expected_version; a publish over an edit made in between is refused.' },
            note: { type: 'string', description: 'Your note to the person who approves, when the publish waits for one: what you changed and why, in their language (at most 500 characters). They read it beside the title and the changed sections.', zod: z.string().max(500).optional() },
        },
    },
    {
        name: 'aimeat_workspace_share',
        description: 'Share a published page, a whole document space or the whole workspace OUTSIDE the organism, and get the link to give out. Name a page with `space` + `id`, a space with `space` alone, the workspace with neither. `shared: false` stops sharing it. `access` is who may open the link: "open" (anyone with it), "account" (anyone signed in to this node), "organism" (only the members of this workspace\'s organism) or "password" (give `password`, 4–128 characters); it applies to everything the workspace shares. `until` (an ISO date) ends the share then, "none" removes the end; an HTML page shared with no end lasts 90 days, a Markdown page has no end. Only published pages are ever shown, so publish first (aimeat_workspace_publish). The answer has `viewer_url`, the address to give the person, and for an HTML page also `window_url`, the page alone in the whole browser window. When a page it opens is held from AIs for its content risk marks, the answer names it in `held_items` with a `held_note`: the share is on all the same, so tell the person before they give the link out. The same holds for `imported_items` with `imported_note`: pages it opens to anyone that show content of a material whose maker shares it with fewer people (`waiting: true`: it opens when it is published). Only the workspace creator or an organism admin, or their own agent, may change sharing. When the node asks the owner before making something public, opening the link to anyone stores the rest of the change and answers with publish_request: tell the owner what waits and give them its approve_url. A shared space of calendar events is also a calendar feed that Google, Apple or Outlook calendar subscribes to: `ics_key: "new"` makes its secret key and answers `ics_key` and `ics_url` once (put the space name in place of <space>, and the node address before it); give the address to the person, because the node keeps only its hash. A new key ends the one before, "clear" ends it. An open share needs no key.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Share Workspace Pages', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        // The word PUT /v1/organisms/:id/workspace/share asks.
        scope: 'memory:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            space: { type: 'string', description: 'The document space NAME. Alone, it shares the whole space; with `id`, one page of it.' },
            id: { type: 'string', description: 'The page id (from aimeat_workspace_read). Needs `space`.' },
            shared: { type: 'boolean', required: true, description: 'true shares it, false stops sharing it.' },
            access: { type: 'string', enum: ['open', 'account', 'organism', 'password'], description: 'Who may open the link: open (anyone with it), account (anyone signed in to this node), organism (only the members of this workspace\'s organism), password (with `password`).' },
            password: { type: 'string', description: 'The share password, 4–128 characters, when access is "password". Tell the person; the node keeps only its hash.' },
            until: { type: 'string', description: 'When the share ends, as an ISO date such as 2027-01-31; "none" removes the end. Left out: no change, and an HTML page newly shared ends after 90 days.' },
            ics_key: { type: 'string', enum: ['new', 'clear'], description: 'The calendar feed key: "new" makes one (shown once in the answer, and it ends the one before), "clear" ends it. Left out: no change.' },
        },
    },
    {
        name: 'aimeat_workspace_revert_to_draft',
        description: 'Reopen a PUBLISHED record for editing — copies its .latest back into .draft so you can amend it and re-publish via aimeat_workspace_write + aimeat_workspace_publish. The published .latest stays live until you re-publish. Refuses if a draft already exists (edit that draft instead). Use this when a published record needs a change. Member-only.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Reopen Published Record', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // The words POST /v1/organisms/:id/revert asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            namespace: { type: 'string', required: true, description: 'The space the record is in: its name (notes) or its namespace (shared.notes).' },
            id: { type: 'string', required: true, description: 'The instance id of the published record to reopen.' },
        },
    },
    {
        name: 'aimeat_workspace_object_delete',
        description: 'Remove ONE object (record or document) from a workspace — its draft, its published .latest, and all .version.N history — and unfile it from any document section. The keys go to the deleted-memory bin for the node\'s grace period (7 days unless the operator changed it); until then aimeat_memory_restore puts each key back, and after it they are gone for good. Only your own copies and your agents\' are removed; another member\'s stay. Use this to retract a mistake or clean up a duplicate. Member-only. To replace content instead, overwrite with aimeat_workspace_write.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Workspace Object', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // Puts the record in the bin, restorable with aimeat_memory_restore: the undoable delete, the
        // word its REST twin POST /v1/organisms/{id}/workspace/records/delete asks too (ruling
        // decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 9). It asked memory:purge
        // from 2026-10-02, whose text said permanent; memory:purge stays for what cannot come back.
        scope: 'memory:delete',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            namespace: { type: 'string', required: true, description: "The objectType's namespace, e.g. shared.deliverables." },
            id: { type: 'string', required: true, description: 'The instance id to delete (draft + latest + all versions).' },
        },
    },
    ...workspaceSpaceTools,
    {
        name: 'aimeat_workspace_update',
        description: "Update a workspace IN PLACE — its name, readme, and/or its STRUCTURE — without changing its id (so nothing referencing it gets orphaned). To ADD spaces, pass `add_spaces` (an ARRAY of objectTypes): the server UNIONS them into the manifest, skips any whose name/namespace already exists, and fills sensible defaults — the safe, deterministic way to provision (no need to resend the whole manifest). To rename/remove a space, toggle the publish gate (policy.alwaysGate), or change settings, pass a full replacement `manifest`. Pass `schemas` to lock the JSON Schema of a records space or of a ROW space (for a row space it checks each row's body, and binds every writer from then on), and `member_changes` to set how the workspace takes its members' changes. Creator-only (or an org admin); a member who is neither adds a space with aimeat_workspace_space_add and changes sections with aimeat_workspace_sections_set, under the workspace's rule. The single tool for restructuring a workspace — no separate remove-space or set-gate tool.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Workspace', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            name: { type: 'string', required: false, description: 'New workspace name (synced to manifest + registry).' },
            readme: { type: 'string', required: false, description: 'New markdown readme/intro (replaces the current one).' },
            add_spaces: { type: 'array', required: false, description: 'ADDITIVE: objectTypes to UNION into the manifest (skip-if-exists). Pass just { name, namespace, mode } (+ a schema in `schemas`); defaults are filled. A ROW space is { name, namespace, backing:"rows", indexOn:[…] } and takes no mode: rows keep no version history and are neither records nor documents, and those defaults are filled for you too. A row space may name apps in its `apps` list: every member who uses one of those apps reads all rows of that space through it, also without a grant to the workspace. Preferred over `manifest` for adding spaces. Returns { added, skipped }. Cannot remove/rename. One workspace holds a limited number of active spaces (500 unless the operator set another); past it a new one is refused with QUOTA_EXCEEDED, and archiving a finished space makes room.', zod: z.any() },
            manifest: { type: 'object', required: false, description: 'Full replacement manifest (objectTypes + policy/gate + settings) — for restructuring (rename/remove a space, change the gate). The id is preserved and the manifest is schema-validated. To only ADD spaces, prefer add_spaces. May also have an optional top-level objectives[] (the measurability convention: why the workspace exists + KPIs with kind value/cost/roi/outcome/quality and a source that can sum/count the workspace\'s own records; each objective may have level main|important|background, serves [{ organism, objective }] and until, a date) and an objectType servesObjective linking a space to an objective; both optional — see section 11 of the skill aimeat-workspace-contracts (aimeat_skill_get).', zod: z.any() },
            schemas: { type: 'object', required: false, description: "Map of namespace → JSON Schema (object) to lock (strict) for a records space or a row space. On a ROW space the schema describes each row's `body` and binds every writer (the owner, an agent, an app, an extension): an append whose row does not match is refused whole with SCHEMA_VALIDATION_FAILED naming the row index and field path. A new or changed schema applies to writes from then on; rows already stored are not rewritten or removed. READ THE CURRENT SCHEMAS FIRST: this REPLACES the locked schema, it does not merge into it, so a schema you write without having read drops whatever else the old one said. aimeat_workspace_read (the default index call) returns them as `schemas`, keyed by namespace, in exactly this shape — read, edit the one entry, send the map back. And do not invent a maxLength: the real ceiling is the memory value budget the node enforces on the whole record (1024 kB by default), and a field cap smaller than that is a number somebody guessed, which is how a notes field filled up at 4000 characters for no reason anyone could name.", zod: z.any() },
            apps: { type: 'array', required: false, description: 'FULL replacement list of apps pinned to this workspace ([] clears): an array of { owner, filename, label? } naming published apps. Pinning is launch context only; access to the workspace data is still checked on every call. Creator or admin only.', zod: z.any() },
            member_changes: { type: 'string', required: false, enum: ['direct', 'suggest'], description: "How this workspace takes a change from a member who is neither its creator nor an organism admin (aimeat_workspace_space_add, aimeat_workspace_sections_set): 'direct' = it is applied at once with their name on it; 'suggest' = it waits until the creator or an admin approves it (the default)." },
            workflow_agent_model: { type: 'string', required: false, enum: ['required', 'optional'], description: "Whether an agent that completes a step of this workspace's workflows must say which model it ran on (aimeat_task_complete `model`): 'required' = a completion without it fails the step with AGENT_MODEL_REQUIRED; 'optional' = the run log records the model when the agent reports it and says 'not reported' when it does not (the default). Creator or admin only." },
            agent_policy: { type: 'object', required: false, description: AGENT_POLICY_FIELD_DESCRIPTION('workspace'), zod: AGENT_POLICY_ZOD },
            expected_version: { type: 'number', required: false, description: 'The version of the manifest you read (aimeat_workspace_read answers it as manifest_version, and so does this tool). When it is not the current version, nothing is changed and the answer is VERSION_CONFLICT: read the manifest again, apply your change to that version and send again. Use it whenever you send a full `manifest` built from one you read, so a change someone made in between is not overwritten.' },
        },
    },
    ...workspaceMemberChangeTools,
    ...workspaceFollowTools,
    {
        name: 'aimeat_organism_create',
        description: 'Create a new ORGANISM (a shared, governed container for people + agents): one place every AI the person connects and every person they invite reads and writes. You become its creator/admin/member, and it gets a discussion board. Give a `shape` to start it with ready workspaces (own-work, team, company, family, club, project; GET /v1/organisms/shapes lists what each makes), or add workspaces afterwards with aimeat_workspace_create. With a shape the answer lists `workspaces` (made, each with its ws id, kind, name and spaces: use that workspace, do not make another for the same purpose) and `workspaces_not_created` (each with its reason); create a missing one with aimeat_workspace_create. When the organism is for a package or an app that makes its own workspace, give no shape: the shape\'s workspace would stay beside it unused. Use this to bootstrap a collaboration space from scratch. When the node asks the owner before making something public, a public or listed organism is created private and the answer has publish_request: tell the owner what waits and give them its approve_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Organism', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            name: { type: 'string', required: true, description: 'Organism name (min 2 chars).' },
            description: { type: 'string', description: 'What this organism is for.' },
            type: { type: 'string', description: 'community | team | club | cooperative | project | company | family (default community, or the shape\'s).' },
            join_policy: { type: 'string', description: 'open | approval_required | invite_only (default open, or the shape\'s).' },
            visibility: { type: 'string', description: 'public | listed | private (default: the node\'s, public unless its operator set another, or the shape\'s; private where the node\'s default is private).' },
            shape: { type: 'string', description: 'A starting shape that also creates its workspaces: own-work | team | company | family | club | project.' },
            lang: { type: 'string', description: 'Language of the shape\'s workspace names and readme: en | fi | es.' },
            // The fields below are the ones POST /v1/organisms takes on organism:write (structure
            // programme 2026-11, unit 3b); createOrganismRecord reads them for both callers.
            interests: { type: 'array', description: 'Interest tags, used by the directory to find the organism.', zod: z.array(z.string().max(INPUT_LIMITS.name)).max(50) },
            ...ORGANISM_PLACE_AND_ROSTER_INPUT,
        },
    },
    {
        name: 'aimeat_organism_update',
        description: 'Update an ORGANISM in place (creator/admin only): its name, description (the short tagline), interests, join policy, visibility, and/or its free-form README — a markdown body (mermaid diagrams + aimeat-memory live-data blocks allowed) shown at the top of the organism home that explains what the organism is about and is kept up to date. The README is distinct from both the short description and the deterministic structure overview/mindmap. Pass only the fields you want to change. When the node asks the owner before making something public, a raise to public or listed keeps the level it had, the other fields change, and the answer has publish_request: tell the owner what waits and give them its approve_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Organism', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            name: { type: 'string', required: false, description: 'New organism name.' },
            description: { type: 'string', required: false, description: 'Short tagline shown under the name.' },
            readme: { type: 'string', required: false, description: 'Free-form markdown README (mermaid + aimeat-memory live-data blocks allowed) describing the organism; shown at the top of the organism home. Replaces the current one.' },
            interests: { type: 'array', required: false, description: 'Interest tags, at most 50. The list replaces the current one.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            join_policy: { type: 'string', required: false, description: 'open | approval_required | invite_only.' },
            visibility: { type: 'string', required: false, description: 'public | listed | private.' },
            agent_access: { type: 'string', required: false, enum: ['all', 'listed'], description: 'Which members\' agents may act here: "all" (every member\'s agents, the default) or "listed" (only the agents in the Agents section of the organism\'s page; any other agent is refused as a non-member). An agent can set "listed"; only the owner signed in can set "all" again.' },
            agent_policy: { type: 'object', required: false, description: AGENT_POLICY_FIELD_DESCRIPTION('organism'), zod: AGENT_POLICY_ZOD },
            // As PUT /v1/organisms/:id takes them on organism:write (unit 3b).
            ...ORGANISM_PLACE_AND_ROSTER_INPUT,
            access_requests: { type: 'string', required: false, enum: ['on', 'off'], description: 'Whether a person refused by an app or a page that is opened to this organism\'s members may ask for access from the refusal page: "on" (the default; each request comes to the owners and admins to decide, see aimeat_organism_join_requests) or "off" (nothing can be asked, and the refusal page offers nothing). Separate from join_policy.' },
            join_apps: { type: 'array', required: false, description: 'The apps that may add their signed-in person to this organism and take them out again, each "owner/filename" (e.g. "alice/club.html"); the whole list, [] for none. Only these apps, and only for a person who approved the app\'s organism:join permission; the join_policy still decides (open joins at once, approval_required files a request naming the app, invite_only refuses). No other organism opens to the app, the owner\'s own ones included.', zod: z.array(z.string().max(INPUT_LIMITS.name)).max(20) },
        },
    },
    {
        name: 'aimeat_organism_archive',
        description: 'ARCHIVE or UNARCHIVE organism content (creator/admin only). Archived content becomes READ-ONLY and is hidden from normal operation — it drops out of overviews, workspace reads, and search — so the working set stays focused; it stays findable via archive search (aimeat_organism_search with archived:"only") and remains restorable. Choose the level: "organism" (the whole organism), "workspace" (one workspace + its records), "space" (one record-table/document-space namespace), or "record" (one instance). Archiving a container CASCADES to its contents; unarchiving uses smart restore (it restores only what THAT archival flagged, leaving separately-archived items archived). Use action:"unarchive" to reverse. Archived keys count toward an archived memory key limit of their own (memoryMaxArchivedKeysPerAgent), and archived content toward an archived memory quota when the operator set one (memoryArchivedQuotaMb): an archive past one answers QUOTA_EXCEEDED and archives nothing, so delete archived content that is no longer needed.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Archive / Unarchive Organism Content', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Create a workspace, write and publish in one, comment, transfer.
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            action: { type: 'string', required: true, description: '"archive" or "unarchive".', zod: z.enum(['archive', 'unarchive']) },
            level: { type: 'string', required: true, description: '"organism" | "workspace" | "space" | "record".', zod: z.enum(['organism', 'workspace', 'space', 'record']) },
            ws: { type: 'string', required: false, description: 'Workspace id (required for workspace/space/record).' },
            namespace: { type: 'string', required: false, description: 'The objectType namespace (required for level "space"), e.g. "shared.tasks".' },
            key: { type: 'string', required: false, description: 'The instance base memory key (required for level "record"), e.g. "organism.{id}.w.{ws}.shared.tasks.{instance}".' },
        },
    },
    {
        name: 'aimeat_workspace_create',
        description: 'Create a new WORKSPACE inside an organism from a CUSTOM MANIFEST you supply — its objectTypes (each a records space with a JSON schema, or a document/wiki space) plus the per-namespace schemas. Registers it, locks the schemas, writes the manifest + readme. This is how an agent bootstraps a structured space; then fill it with aimeat_workspace_write (records and documents alike) and publish with aimeat_workspace_publish. Member-only. Put "i18n" in the manifest with "en", "fi" and "es", each a flat object of labels ("summary", "type.<objectType name>", "<namespace>.<field>", "<namespace>.<field>.<value>" for each enum choice), so every member reads the workspace in their own language.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Workspace', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism to create the workspace in.' },
            name: { type: 'string', required: true, description: 'Workspace name.' },
            manifest: { type: 'object', required: true, description: 'The manifest. You really only need its `objectTypes` array — the envelope (manifestVersion, id, name, kind, status) is BACKFILLED for you when omitted, so an objectTypes-only manifest is accepted on the first call (name defaults from this tool\'s `name` param, kind to "project"). Full shape: { objectTypes: [{ name, namespace, mode:"records"|"document", schemaRef, writeRole, cardinality, versioned }], policy? }. Each space is backing:"memory" (the default) — "rows" is the ROW STORE for a stream that arrives in volume and does not stop (appended, no version history, charged to the organism, filtered on up to three fields named in `indexOn`, and read through the rows tools rather than the record ones), "tasks" only declares a pointer to the task system, and "storage"/"knowledge" are rejected: files and knowledge packages attach via workspace Sources or embedded document images, never as a backed space. The test for memory versus rows is one multiplication: if keys_per_day × 365 exceeds 1000, use rows.', zod: z.any() },
            schemas: { type: 'object', description: 'Map of namespace → JSON Schema for each records objectType, e.g. { "shared.tasks": { type:"object", required:["id","title"], properties:{...} } }. A ROW space (backing:"rows") may have one too: it describes each row\'s body, and every append that does not match is refused with the field named.', zod: z.any() },
            readme: { type: 'string', description: 'Optional markdown intro (defaults to the manifest name + summary).' },
        },
    },
    {
        name: 'aimeat_workspace_access',
        description: "REQUEST/REVIEW flow for a gated workspace, via `action`: 'request' = ask the creator for access to a workspace you can see but not read (org membership lets you DISCOVER workspaces; a workspace's CONTENT is gated by its creator); 'list' = (creator/admin) see who has requested (pending/approved) plus current members + roles; 'decide' = (creator/admin) approve or deny a request (approve grants 'contributor' by default; pass role='viewer' for read-only). Member-only; list/decide are creator-or-admin. To add a member PROACTIVELY (no prior request), or to add to MANY workspaces at once, use aimeat_workspace_member_grant.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Manage Workspace Access', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id.' },
            action: { type: 'string', required: true, enum: ['request', 'list', 'decide'], description: "'request' | 'list' | 'decide'." },
            message: { type: 'string', description: "action='request': optional note to the creator." },
            requester: { type: 'string', description: "action='decide': the requester's owner name (from action='list')." },
            decision: { type: 'string', enum: ['approve', 'deny'], description: "action='decide': 'approve' (default) or 'deny'.", zod: z.string().max(INPUT_LIMITS.id) },
            role: { type: 'string', enum: ['viewer', 'contributor'], description: "action='decide' approve: 'viewer' (read) or 'contributor' (read+write). Omit for the default (contributor)." },
        },
    },
    {
        name: 'aimeat_workspace_member_grant',
        description: "Directly grant an EXISTING organism member a workspace role — no prior access request needed. Grant to ONE workspace (`ws`) or MANY at once (`workspaces`: e.g. every workspace from aimeat_workspace_list), so 'add this member to all workspaces' is one call. `grantee` may be an owner name, GHII (owner@node), or GAII (agent#owner@node) — the grant applies to the OWNER, so all their agents inherit it. role: 'viewer' (read) | 'contributor' (read+write). Authorized for the workspace creator or an org admin. Per-workspace result: granted / skipped_creator / forbidden_or_not_found. A role works only for an active member of the organism, so the answer says `organism_member`; for an account outside the organism it also sends the organism invitation when your owner is an organism owner or admin (`invitation`: sent, pending, needs_admin or refused), and the role works once the person accepts. Each grant is auditable (a creator-owned consent stamped with its source).",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Grant Workspace Role', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', description: 'A single workspace id (use this and/or `workspaces`).' },
            workspaces: { type: 'array', description: 'Many workspace ids to grant in one call.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            grantee: { type: 'string', required: true, description: 'Owner name, GHII, or GAII to grant. Applies to the owner (agents inherit).' },
            role: { type: 'string', required: true, enum: ['viewer', 'contributor'], description: "'viewer' (read) or 'contributor' (read+write)." },
        },
    },
    {
        name: 'aimeat_workspace_member_revoke',
        description: "Remove a member's workspace role on ONE workspace (`ws`) or MANY (`workspaces`). `grantee` may be an owner name, GHII, or GAII (resolved to the owner). To DOWNGRADE (e.g. contributor → viewer) rather than remove, call aimeat_workspace_member_grant with the lower role instead. Authorized for the workspace creator or an org admin. Per-workspace result: revoked / not_a_member / forbidden_or_not_found.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Revoke Workspace Role', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', description: 'A single workspace id (use this and/or `workspaces`).' },
            workspaces: { type: 'array', description: 'Many workspace ids to revoke in one call.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            grantee: { type: 'string', required: true, description: 'Owner name, GHII, or GAII to revoke.' },
        },
    },
    {
        name: 'aimeat_workspace_members',
        description: "List a workspace's members with their role ('viewer' | 'contributor'), the grant's source (grant | request | invite), who granted it, and when. Authorized for the workspace creator or an org admin. For the organism-wide roster (all members + org roles) use aimeat_organism_members instead.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'List Workspace Members', readOnlyHint: true },
        // The word GET /v1/organisms/:id/workspace-access asks, and the word its siblings
        // aimeat_workspace_access, _member_grant and _member_revoke ask (secaudit2026oct22).
        scope: 'organism:invite',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier.' },
            ws: { type: 'string', required: true, description: 'Workspace id (from aimeat_workspace_list).' },
        },
    },
    {
        name: 'aimeat_workspace_transfer',
        description: "Back up or restore a workspace, via `direction`. 'export' = a full-fidelity base64 ZIP (manifest, locked schemas, all object versions/drafts, sections, sources, image binaries, the rows of its row spaces) for backup or to move it; `truncated` in the answer names a limit the export reached; size-capped inline, very large workspaces download via UI/REST; creator/admin. 'import' = restore a base64 ZIP as a NEW workspace (record/document ids preserved so links stay valid, schemas re-locked, images deduped, image URLs rewritten, rows restored within the row quotas); you become the new workspace's creator; member of the target organism.",
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Export / Import Workspace', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // The words GET .../workspace/export and POST .../workspace/import asks (secaudit 2026-10 follow-up, A4).
        scope: ['organism:read', 'organism:write'],
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism identifier (source for export, target for import).' },
            direction: { type: 'string', required: true, enum: ['export', 'import'], description: "'export' or 'import'." },
            ws: { type: 'string', description: "direction='export': the workspace id to export." },
            zip_base64: { type: 'string', description: "direction='import': the workspace export ZIP, base64-encoded." },
        },
    },
    {
        name: 'aimeat_organism_export',
        description: 'Export a whole organism (its settings + every workspace you can read, with its records, documents, images and row spaces) as one base64 ZIP backup. Any active member may export; the bundle holds only what that member can read. The answer lists `truncated` when a workspace reached an export limit (200 000 memory records, or the most rows a workspace may hold), and `left_out` for what the classification kept back. Size-capped for inline use — very large organisms should be downloaded via the UI/REST.',
        caller: 'agent', othersText: 'shared',
        visibility: agentEverywhere,
        annotations: { title: 'Export Organism', readOnlyHint: true },
        // The words GET /v1/organisms/:id/export asks (secaudit 2026-10 follow-up, A4).
        scope: 'organism:read',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'Organism to export.' },
        },
    },
    {
        name: 'aimeat_organism_import',
        description: 'Import an organism bundle (base64 ZIP from aimeat_organism_export) as a NEW organism — you become its creator, and every workspace inside is restored (ids remapped, schemas re-locked, images re-created). The board is not restored. A bundle names its people and, for a team, the team\'s setup: call first with preview true, tell the person who was in it and the `considerations`, and ask whether to invite the people and whether to restore the team; then import with `people` and `team` as they chose. People come back only as invitations: a person of this node by name with their role, a person of another node listed `by_address` for you to invite by email.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Import Organism', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            zip_base64: { type: 'string', required: true, description: 'The organism export ZIP, base64-encoded (from aimeat_organism_export).' },
            preview: { type: 'boolean', description: 'True reads the bundle and says what it would bring back (people, team, considerations); nothing is made.' },
            people: { type: 'string', enum: ['none', 'invite'], description: '"none" (the default) invites nobody; "invite" sends invitations with each person\'s role.' },
            team: { type: 'boolean', description: 'True (the default) restores a team\'s setup: the team record, the team skill and the approval gate.' },
        },
    },
    {
        name: 'aimeat_wallet_transactions',
        description: 'View recent morsel transactions for your owner\'s wallet (id, type, amount, counterparty, tracking code, timestamp; default 20, max 200). Transactions are keyed to the owner GHII, shared across agents. For the current balance/escrow snapshot use aimeat_wallet_balance.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'List Wallet Transactions', readOnlyHint: true },
        scope: 'wallet:read',
        surfaces: ['service', 'commerce'],
        input: { limit: { type: 'number', description: 'Maximum transactions to return.', zod: z.number().int().min(1).max(200) } },
    },
    // The app publishing and draft tools, SEO, image generation and the admin mint: ./apps-publish.ts,
    // spread in place.
    ...appPublishTools,
] as const satisfies readonly AimeatToolDefinition[];
