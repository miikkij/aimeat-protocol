/**
 * @file organisms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP organisms tools and resource registrations. Provides 5 tools for organism
 *   management (list, get, join, leave, members) and 1 resource template for reading organism
 *   details + members via the MCP resource protocol.
 * @structure
 *   - registerOrganismsTools() — registers all organism tools and resources on an McpServer instance
 * @usage
 *   import { registerOrganismsTools } from './organisms.js';
 *   registerOrganismsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, caller);
 * @version-history
 *   2026-12-27 — aimeat_workspace_comment answers QUOTA_EXCEEDED for a comment its writer's storage limit
 *     does not take (security review portion 72, item 10).
 *   2026-12-26 — The organism-details resource answers a missing or hidden organism with NOT_FOUND and the next step.
 *   2026-12-25 — commentPrefix is imported from services/place/comment-thread.ts, where it moved; no change in behaviour.
 *   2026-12-25 — aimeat_organism_members gives each agent `mcp_connected`, and its mcp_last_seen only as
 *     its owner shows their presence to the caller (services/contact/presence.ts hiddenAgents).
 *   2026-12-25 — aimeat_organism_list states who runs each organism (others-text-writers.ts).
 *   2026-12-25 — The organism resource answers a private organism the caller has no relation to as a
 *     missing one (services/place/known-to.ts; consumer accounts phase 1, row 7).
 *   2026-12-23 — aimeat_organism_search answers the content_risk_warning of its hits, as GET
 *     /v1/organisms/:id/search does (security review portion 41, C2).
 *   2026-12-15 — The organism resource, aimeat_organism_get and aimeat_organism_members take the rows a
 *     hidden roster shows from accountabilityRows (services/organism/operations/privacy.ts), the rule GET
 *     /v1/organisms/:id/members asks; each carried its own copy with fewer terms. The answers are the
 *     same today (coherence remark 12, security review M16).
 *   2026-12-03 — aimeat_organism_update takes agent_policy, the organism's AI rules, as PUT
 *     /v1/organisms/:id does (services/place/agent-policy-set.ts).
 *   2026-11-21 — aimeat_organism_get carries the organism's own `objectives` for a member, with level,
 *     serves, until and their KPIs (services/structure/organism-objectives.ts).
 *   2026-11-21 — aimeat_workspace_comment hands the config to addComment (content risk marks);
 *     aimeat_workspace_comments carries each comment's content_risk and leaves a held one's body out.
 *   2026-11-20 — aimeat_organism_get carries `value_per_member` for a member while the creators see the
 *     value report per member (services/value/per-member.ts).
 *   2026-11-20 — aimeat_organism_get carries the organism's directive for a member and its answer
 *     counts for a creator or admin (services/place/directives.ts).
 *   2026-11-15 — aimeat_organism_import takes preview, people and team (services/team/transfer.ts, T12).
 *   2026-11-14 — aimeat_organism_members gives each member's agent `mcp_last_seen`, as the members
 *     route does, so an AI can say whose own AI is connected.
 *   2026-11-14 — Registers the team tools (mcp/teams.ts): aimeat_team_setup and aimeat_team_status.
 *   2026-11-14 — aimeat_organism_list's member half calls listedOrganisms (services/organism-read/
 *     list.ts), the member list GET /v1/organisms?member=<owner> serves; the parity section MEMBER-LIST
 *     gives the owner's agent, another owner's agent and the operator's agent one answer. This file
 *     calls storage directly nowhere now (structure programme 2026-11, unit 2b).
 *   2026-11-14 — aimeat_organism_join asks services/organism-read/member.ts organismToJoin, the rule
 *     POST /v1/organisms/:id/join now asks too (developer approval 2026-11-14).
 *   2026-11-14 — aimeat_organism_members reads through services/organism-read/member.ts
 *     organismRosterFor: a private organism's member list is for its active members only, as on
 *     GET /v1/organisms/:id/members and GET /v1/organisms/:id (developer approval 2026-11-14).
 *   2026-11-14 — aimeat_organism_get and the organism resource read through services/organism-read/
 *     member.ts organismShownTo, the visibility rule GET /v1/organisms/:id asks: a private organism by
 *     an active membership row in place of the organism's members list, one answer per caller
 *     (parity section ORG-READ; structure programme 2026-11, unit 2b phase B).
 *   2026-11-13 — aimeat_organism_search, the three comment tools, aimeat_organism_update and
 *     aimeat_organism_export read the organism through services/organism-read/ (member.ts,
 *     comments.ts, manager.ts), the gate their REST routes ask (structure programme 2026-11, unit 2b).
 *     aimeat_organism_list's public half and the resource list call listedOrganisms (list.ts), the
 *     browse GET /v1/organisms serves; aimeat_organism_leave calls leaveOrganismAs (leave.ts).
 *   2026-11-13 — SECURITY: aimeat_organism_members names no agent when the roster is hidden from the
 *     caller, by the members route's rule (rosterAgentsFor); aimeat_organism_list filters with
 *     organismsAdmitting, which GET /v1/organisms?member= now asks too (structure programme 2026-11, unit 7).
 *   2026-11-13 — aimeat_organism_list filters by visibility over what it already lists (unit 3b).
 *   2026-11-13 — aimeat_organism_update hands location, max_members and member_visibility to
 *     updateOrganismRecord, as PUT /v1/organisms/:id does (unit 3b).
 *   2026-11-13 — aimeat_organism_create hands interests, location, max_members and member_visibility
 *     to createOrganismRecord, as POST /v1/organisms does (structure programme 2026-11, unit 3b).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_organism_create and aimeat_organism_update ask the publish gate with the
 *     session's caller and render `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-16 — aimeat_organism_archive runs organismArchiveOp (services/organism-archive-op.ts), the
 *     operation POST /v1/organisms/:id/archive runs: the role comes from archiveRoleOf, so an attached
 *     agent of the creator is refused as on REST, the archive writes the organism timeline entry, and
 *     a refusal reads `CODE: message` (QA audit D2-08).
 *   2026-10-15 — The name-invite group gets the session caller, so accepting asks for the person in
 *     person (feature-list audit #57).
 *   2026-10-15 — aimeat_organism_create with a shape answers `workspaces_not_created` beside `workspaces` (feature-list audit #56).
 *     aimeat_organism_export answers `truncated` when a workspace's export reached a limit (feature-list audit #68).
 *   2026-10-15 — The organism-details resource refuses a private organism the caller is not a member
 *     of with resourceRefusal (FORBIDDEN and a next step) instead of the bare "Access denied"
 *     (feature-list audit #186).
 *   2026-10-13 — aimeat_organism_archive hands the session's scopes to the fenced-space rule: a
 *     session that covers organism:direct archives and brings back a record of a space that names
 *     extensions (ruled by the developer on 2026-10-13).
 *   2026-10-13 — aimeat_organism_archive asks the fenced-space rule (services/place/fenced-space.ts) for a
 *     record or a space before it archives or brings back: a record space that names extensions
 *     takes that from an agent only through one of them (ruled by the developer on 2026-10-13).
 *   2026-10-08 — aimeat_workspace_comment asks a declaration's provenance:write of the session's scopes
 *     too (aiprov E8).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9). The roster's operator answer is caller().operator(), which is isOperatorCaller for the session.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   2026-10-05 — The roster checks (the organism resource, aimeat_organism_get, aimeat_organism_members)
 *     pass isOperatorCaller's answer for the session (the caller's GAII, roles ['agent'], its scopes) to
 *     canSeeMembers, and aimeat_organism_members lists the agents for the operator, as the REST members
 *     route does: the operator's agent holding operator:admin sees a hidden roster on both surfaces
 *     (secaudit 2026-10, C2). The register function takes the session's scopes.
 *   2026-09-30 —aimeat_workspace_comment_delete: the comment's author or the organism's creator or an
 *     admin removes a comment, through deleteComment() as the REST route does. There was no MCP tool
 *     for it, so an agent could write a comment it had no way to take back.
 *   2026-09-29 — aimeat_organism_export answers `left_out`, what the classification kept out of the
 *     bundle (TARGET-082 review).
 *   2026-09-29 — aimeat_workspace_comments passes the agent's classification reader to listComments
 *     (TARGET-082 V4).
 *   2026-09-29 — aimeat_organism_search passes the agent's classification reader (TARGET-082).
 *   2026-11-29 — aimeat_organism_update takes join_apps and answers the list it set.
 *   2026-11-12 — aimeat_organism_update takes access_requests; registers the join-request tools
 *     (mcp/organism-join-requests.ts).
 *   2026-09-28 — aimeat_organism_update takes agent_access; an agent can narrow it, never widen it.
 *     aimeat_organism_members names only the agents the organism admits.
 *   v1.8.2 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.9.0 — 2026-10-01 — aimeat_organism_create takes `shape` and `lang` (a starting shape and its
 *     workspaces, the same call POST /v1/organisms makes), and its type presets add company and family.
 *   v1.8.1 — 2026-08-29 — aimeat_organism_create's `type` is described as free text with five presets.
 *   v1.8.0 — 2026-08-11 — create/update/join/leave call services/organism-lifecycle.ts, the same
 *     writer the REST routes use (August 2026 MCP audit step 8). The tools keep their gates and their
 *     text; four side effects the copies disagreed on now happen on both surfaces: the join-request
 *     notifications, the `organisms` change-bus emit, the structure snapshot and the public feed entry.
 *   v1.6.0 — 2026-07-16 — invite carries role + workspace grants (shared services/invitations.ts core);
 *     new member_add (direct add), invitation_update, invitation_cancel tools; respond-accept applies grants.
 *   v1.2.0 — 2026-07-16 — members roster rosters agents via getAgentsByOwners (one IN, was per-member)
 *   v1.x -- 2026-07-02 -- readme param description mentions aimeat-memory live-data blocks (with mermaid).
 *   v1.0.0 — 2026-03-21 — Initial creation: 5 tools + 1 resource for organism management via MCP
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 -- 2026-06-08 -- Add aimeat_organism_create (mirrors POST /v1/organisms; membership keyed
 *     by the bare owner name, matching the route + workspace gate).
 *   v1.4.0 -- 2026-06-10 -- organism_members lists each member's agents (implicit same-owner access
 *     made enumerable — audit gap: join answered ALREADY_MEMBER but no surface showed which agents
 *     can act in the organism). Active-member callers only; matches the REST members route.
 *   v1.5.0 -- 2026-06-22 -- Add aimeat_organism_update (creator/admin): edit name/description/interests/
 *     join_policy/visibility and the free-form README (organism.{id}.meta.readme). Mirrors PUT /v1/organisms/:id.
 *   v1.7.0 -- 2026-08-01 -- TARGET-058 Phase 8b. aimeat_workspace_comment accepts an `ai_provenance`
 *     declaration and stamps the body through provenanceForWrite(); the id lands on the comment's own
 *     memory row, so a reader resolves it from the comment rather than by hash.
 */

import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { AiProvenanceRecordRow, Storage } from '../storage/interface.js';
import { localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { exportOrganism } from '../services/organism-transfer/export.js';
import { importOrganism, previewOrganismImport } from '../services/organism-transfer/import.js';
import { parseTransferOptions } from '../services/team/transfer.js';
import { registerOrganismNameInviteTools } from './organisms-name-invites.js';
import { registerOrganismEmailInviteTools } from './organisms-email-invites.js';
import { searchOrganismContent } from '../services/organism/operations/search.js';
import { organismArchiveOp } from '../services/organism/operations/archive-op.js';
import { addComment, CommentRefused, listComments, type WorkspaceComment } from '../services/organism/operations/comments.js';
import { commentPrefix } from '../services/place/comment-thread.js';
import { riskForRead, commentRiskItems, withRisk } from '../services/content/risk-read.js';
import { commentWorkspace, deleteCommentIn } from '../services/organism-read/comments.js';
import { organismMemberGate, organismForActiveMember, organismShownTo, organismRosterFor, organismToJoin } from '../services/organism-read/member.js';
import { organismForManager } from '../services/organism-read/manager.js';
import { listedOrganisms } from '../services/organism-read/list.js';
import { knownOrganism, ORGANISM_NOT_FOUND } from '../services/place/known-to.js';
import { leaveOrganismAs } from '../services/organism-read/leave.js';
import { toolError } from './tool-error.js';
import { withWriters } from './others-text-writers.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho } from '../services/ai/provenance-result.js';
import { provenanceForWrite } from '../services/ai-provenance/provenance.js';
import { createOrganismRecord, updateOrganismRecord, joinOrganism } from '../services/organism/lifecycle.js';
import { canSeeMembers, rosterAgentsFor, writesPastAppRules, accountabilityRows, type RosterCaller } from '../services/organism/operations/privacy.js';
import { emitChange } from '../services/event-bus.js';
import { presence } from '../services/contact/presence.js';
import { ZipSecurityError } from '../services/compression/safe-zip.js';
import { recordSecurityIncident } from '../services/security-incident.js';
import { organismOwners } from '../services/place/owners.js';
import { readerForAgent } from '../services/classification/reader.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { resourceRefusal } from './resource-refusal.js';
import { registerOrganismJoinRequestTools } from './organism-join-requests.js';
import { registerTeamTools } from './teams.js';
import { directiveFields } from '../services/place/directives.js';
import { agentPolicyFields } from '../services/place/agent-policy.js';
import { objectiveFields } from '../services/structure/organism-objectives.js';
import { perMemberFields } from '../services/value/per-member.js';

export function registerOrganismsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes. Unused here: the session caller below carries them. */
    _scopes: readonly string[] = [],
    /** The session's caller (services/caller-context.ts): the roster's operator check asks
     *  operator:admin of its scopes. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    /** The owner's BARE name. Membership records, organism.members[], creatorGhii and admins are all
     *  keyed by the bare owner name (see aimeat_organism_create), NOT the full GHII — so visibility,
     *  list-by-member, and join/leave checks must compare against the bare name. */
    function getOwnerName(): string {
        return localAccountName(agentGaii);
    }

    /** The roster caller as routes/organisms/membership.ts builds it from req.auth: the account name,
     *  and isOperatorCaller's answer for this session (the operator's agent holding operator:admin). */
    async function rosterCaller(): Promise<RosterCaller> {
        const session = caller();
        return {
            ownerName: session.owner,
            isOperator: await session.operator(),
        };
    }

    // ── Resource: organism details ──
    mcp.registerResource(
        'organism-details',
        new ResourceTemplate('aimeat://organisms/{id}', {
            list: async () => {
                // The browse GET /v1/organisms serves with no query: services/organism-read/list.ts.
                const organisms = await listedOrganisms({ storage, config }, caller().auth, {});
                return {
                    resources: organisms.map(o => ({
                        uri: `aimeat://organisms/${encodeURIComponent(o.id)}`,
                        name: o.name,
                        mimeType: 'application/json',
                        description: `Organism: ${o.name} (${o.visibility}, ${o.type})`,
                    })),
                };
            },
        }),
        { mimeType: 'application/json', description: 'Organism details and members' },
        async (uri, variables) => {
            const id = decodeURIComponent(variables.id as string);
            // The organism, the visibility rule and its active members: services/organism-read/member.ts,
            // which GET /v1/organisms/:id asks too.
            const shown = await organismShownTo(storage, id, { owner: getOwnerName() });
            // Only somebody with a relation to a private organism reads that it is private (known-to.ts).
            if (!shown.ok && !(await knownOrganism(storage, id, { principal: agentGaii, owner: getOwnerName(), auth: caller().auth }))) {
                return resourceRefusal(uri, 'NOT_FOUND', `${ORGANISM_NOT_FOUND}. Search the organisms you can join, or list your own, to find its id.`);
            }
            if (!shown.ok) {
                return resourceRefusal(uri, 'FORBIDDEN', 'This organism is private and you are not a member of it yet. '
                    + 'Ask one of its owners for an invitation, or search the organisms you can join instead.');
            }
            const { organism, members: allMembers } = shown;
            // Roster privacy (memberVisibility): below the tier only creator/admin rows + own row.
            const canSeeRoster = await canSeeMembers(storage, organism, await rosterCaller());
            const members = canSeeRoster ? allMembers
                : accountabilityRows(organism, allMembers, getOwnerName());
            return {
                contents: [{
                    uri: uri.toString(),
                    text: JSON.stringify({
                        id: organism.id,
                        name: organism.name,
                        description: organism.description,
                        type: organism.type,
                        visibility: organism.visibility,
                        join_policy: organism.joinPolicy,
                        max_members: organism.maxMembers,
                        board_id: organism.boardId,
                        owners: organismOwners(organism),
                        created_by: organism.createdBy,
                        creator_ghii: organism.creatorGhii,
                        admins: organism.admins,
                        interests: organism.interests,
                        location: organism.location,
                        member_count: allMembers.length,
                        members_hidden: !canSeeRoster,
                        members: members.map(m => ({
                            id: m.id,
                            ghii: m.ghii,
                            role: m.role,
                            status: m.status,
                            joined_at: m.joinedAt,
                        })),
                        created_at: organism.createdAt,
                        updated_at: organism.updatedAt,
                    }),
                    mimeType: 'application/json',
                }],
            };
        },
    );

    // ── Tool 1: aimeat_organism_list ──
    mcp.registerTool(
        'aimeat_organism_list',
        {
            description: descriptionFor('aimeat_organism_list'),
            inputSchema: zodShapeFor('aimeat_organism_list'),
            annotations: annotationsFor('aimeat_organism_list'),
        },
        async ({ visibility }) => {
            const ownerName = getOwnerName();
            // Get public organisms (archived ones are read-only/hidden from AI operations — excluded):
            // the browse GET /v1/organisms serves with no query (services/organism-read/list.ts).
            const publicOrgs = await listedOrganisms({ storage, config }, caller().auth, {});
            // The organisms the owner is a member of (private ones included; archived ones left out for
            // an agent; an organism that does not admit this agent left out, agentAccess): the member
            // list GET /v1/organisms?member=<owner> serves, services/organism-read/list.ts (parity
            // sections MEMBER-LIST, BARRED and ARCHIVED-LIST).
            const memberOrgs = await listedOrganisms({ storage, config }, caller().auth, { member: ownerName });
            // Merge, deduplicate by id
            const seen = new Set<string>();
            const all = [...publicOrgs, ...memberOrgs].filter(o => {
                if (seen.has(o.id)) return false;
                seen.add(o.id);
                return true;
            // ?visibility= on GET /v1/organisms, as a filter over what this list already shows (unit 3b).
            }).filter(o => !visibility || o.visibility === visibility);
            return withWriters({
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(all.map(o => ({
                        id: o.id,
                        name: o.name,
                        description: o.description,
                        type: o.type,
                        visibility: o.visibility,
                        join_policy: o.joinPolicy,
                        member_count: o.members.length,
                        board_id: o.boardId,
                        interests: o.interests,
                        location: o.location,
                        created_at: o.createdAt,
                    }))),
                }],
            // The people who may write an organism's name and description.
            }, all.flatMap(o => [o.createdBy, ...o.owners, ...o.admins]));
        },
    );

    // ── Tool 2: aimeat_organism_get ──
    mcp.registerTool(
        'aimeat_organism_get',
        {
            description: descriptionFor('aimeat_organism_get'),
            inputSchema: zodShapeFor('aimeat_organism_get'),
            annotations: annotationsFor('aimeat_organism_get'),
        },
        async ({ organism_id }) => {
            // The organism, the visibility rule and its active members: services/organism-read/member.ts,
            // which GET /v1/organisms/:id asks too.
            const shown = await organismShownTo(storage, organism_id, { owner: getOwnerName() });
            if (!shown.ok) return { content: [{ type: 'text' as const, text: shown.code === 'NOT_FOUND' ? 'Organism not found' : 'Access denied' }], isError: true };
            const { organism, members: allMembers } = shown;
            // Roster privacy (memberVisibility): below the tier only creator/admin rows + own row.
            const canSeeRoster = await canSeeMembers(storage, organism, await rosterCaller());
            const members = canSeeRoster ? allMembers
                : accountabilityRows(organism, allMembers, getOwnerName());

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: organism.id,
                        name: organism.name,
                        description: organism.description,
                        type: organism.type,
                        visibility: organism.visibility,
                        join_policy: organism.joinPolicy,
                        max_members: organism.maxMembers,
                        board_id: organism.boardId,
                        owners: organismOwners(organism),
                        created_by: organism.createdBy,
                        creator_ghii: organism.creatorGhii,
                        admins: organism.admins,
                        interests: organism.interests,
                        location: organism.location,
                        member_count: allMembers.length,
                        members_hidden: !canSeeRoster,
                        members: members.map(m => ({
                            id: m.id,
                            ghii: m.ghii,
                            role: m.role,
                            status: m.status,
                            joined_at: m.joinedAt,
                        })),
                        created_at: organism.createdAt,
                        updated_at: organism.updatedAt,
                        // What the organism's creators ask a member's AI to do (services/place/directives.ts).
                        ...await directiveFields({ storage, config }, getOwnerName(), organism.id),
                        // The organism's AI rules and which acts wait for a person, for an active
                        // member only (services/place/agent-policy.ts).
                        ...(allMembers.some(m => m.ghii === getOwnerName() && m.status === 'active')
                            ? await agentPolicyFields({ storage, config }, organism.id) : {}),
                        // Whether the creators see the value report per member, and your own numbers.
                        ...await perMemberFields({ storage, config }, getOwnerName(), organism.id),
                        // The organism's own objectives, for a member (services/structure/organism-objectives.ts).
                        ...await objectiveFields({ storage, config }, getOwnerName(), organism.id, caller().ownerGhii, readerForAgent({ storage, config }, agentGaii)),
                    }),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_organism_join ──
    mcp.registerTool(
        'aimeat_organism_join',
        {
            description: descriptionFor('aimeat_organism_join'),
            inputSchema: zodShapeFor('aimeat_organism_join'),
            annotations: annotationsFor('aimeat_organism_join'),
        },
        async ({ organism_id, message }) => {
            // A private organism a caller is not in answers as if it did not exist, here as on
            // POST /v1/organisms/:id/join: services/organism-read/member.ts organismToJoin, which both
            // ask, so an id alone opens no private organism (developer approval 2026-11-14).
            const target = await organismToJoin(storage, organism_id, { owner: getOwnerName() });
            if (!target.ok) return { content: [{ type: 'text' as const, text: 'Organism not found' }], isError: true };
            const organism = target.organism;

            // The membership checks, capacity, the policy branch and the approver notifications are
            // the shared writer's (services/organism/lifecycle.ts, same call POST /:id/join makes).
            const result = await joinOrganism({ storage, config }, organism, getOwnerName(), message);
            if (!result.ok) {
                // The invitation refusal names the tool that resolves it; the rest render the
                // service's own message.
                const text = result.code === 'ALREADY_INVITED'
                    ? 'You have a pending invitation — accept it with aimeat_organism_invitation_respond instead'
                    : result.message;
                return { content: [{ type: 'text' as const, text }], isError: true };
            }
            if (result.outcome === 'joined') {
                emitResourceUpdated(agentGaii, `aimeat://organisms/${encodeURIComponent(organism_id)}`);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'joined', organism_id }) }] };
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'pending_approval', organism_id }) }] };
        },
    );

    // ── Tool 4: aimeat_organism_leave ──
    mcp.registerTool(
        'aimeat_organism_leave',
        {
            description: descriptionFor('aimeat_organism_leave'),
            inputSchema: zodShapeFor('aimeat_organism_leave'),
            annotations: annotationsFor('aimeat_organism_leave'),
        },
        async ({ organism_id }) => {
            // Shared with POST /:id/leave (services/organism-read/leave.ts): the organism read, then
            // the membership row and the roster/admin sync together (services/organism/lifecycle.ts).
            const result = await leaveOrganismAs({ storage, config }, organism_id, { owner: getOwnerName() });
            if (!result.ok) return { content: [{ type: 'text' as const, text: result.message }], isError: true };

            emitResourceUpdated(agentGaii, `aimeat://organisms/${encodeURIComponent(organism_id)}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ left: true, organism_id }) }] };
        },
    );

    // ── Tool 5: aimeat_organism_members ──
    mcp.registerTool(
        'aimeat_organism_members',
        {
            description: descriptionFor('aimeat_organism_members'),
            inputSchema: zodShapeFor('aimeat_organism_members'),
            annotations: annotationsFor('aimeat_organism_members'),
        },
        async ({ organism_id, role, status }) => {
            // The organism, the rule (a private organism's member list is for its active members
            // only) and the member rows: services/organism-read/member.ts, which
            // GET /v1/organisms/:id/members asks too (developer approval 2026-11-14).
            const shown = await organismRosterFor(storage, organism_id, { owner: getOwnerName() }, { role, status });
            if (!shown.ok) return { content: [{ type: 'text' as const, text: shown.code === 'NOT_FOUND' ? 'Organism not found' : 'Access denied' }], isError: true };
            const { organism, members: allMembers } = shown;

            // Roster privacy (memberVisibility): below the tier the listing shrinks to the
            // accountability rows — creator/admins + the caller's own row (matches REST /members).
            const caller = await rosterCaller();
            const canSeeRoster = await canSeeMembers(storage, organism, caller);
            const members = canSeeRoster ? allMembers
                : accountabilityRows(organism, allMembers, getOwnerName());

            // Same-owner agents inherit a member's access implicitly, so "who can touch this
            // organism" is enumerable: the agents per member, to whom and which ones, are the REST
            // members route's rule (services/organism/operations/privacy.ts rosterAgentsFor). A hidden roster
            // names none (structure programme 2026-11, unit 7).
            const admitted = await rosterAgentsFor(storage, organism, caller, canSeeRoster, members.map(m => localAccountName(m.ghii)));
            const canSeeAgents = admitted !== null;
            const agentsByOwner = new Map<string, { gaii: string; name: string; mcp_connected: boolean; mcp_last_seen: string | null; writes_past_app_rules: boolean }[]>();
            // The time only as the agent's owner shows their presence; whether an AI was ever connected always.
            const hidden = await presence.hiddenAgents(getAgentGaii(), [...(admitted?.values() ?? [])].flat().map(a => a.gaii));
            for (const [name, agents] of admitted ?? []) agentsByOwner.set(name, agents.map(a => ({ gaii: a.gaii, name: a.name, mcp_connected: !!a.mcpLastSeen, mcp_last_seen: hidden.has(a.gaii) ? null : a.mcpLastSeen ?? null, writes_past_app_rules: writesPastAppRules(a) })));

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(members.map(m => ({
                        id: m.id,
                        ghii: m.ghii,
                        role: m.role,
                        status: m.status,
                        joined_at: m.joinedAt,
                        invited_by: m.invitedBy,
                        ...(canSeeAgents ? { agents: agentsByOwner.get(localAccountName(m.ghii)) ?? [] } : {}),
                    }))),
                }],
            };
        },
    );

    // ── Name-invitation + direct-add tools (invite, member_add, invitation_update,
    // invitation_cancel, invitations, invitation_respond) — extracted to organisms-name-invites.ts;
    // registered here to preserve tool order.
    registerOrganismNameInviteTools(mcp, storage, config, getOwnerName, agentGaii, emitResourceUpdated, caller);

    // ── Join-request tools (access_request, join_requests, join_request_review) ──
    // In organism-join-requests.ts (max-file-lines).
    registerOrganismJoinRequestTools(mcp, config, storage, getOwnerName, agentGaii, emitResourceUpdated, caller);

    // ── Email-invitation tools (invite_email, invitations_email, invitation_email_cancel) ──
    // Extracted to organisms-email-invites.ts; registered here to preserve tool order.
    registerOrganismEmailInviteTools(mcp, storage, config, getOwnerName);

    // ── Team tools (team_setup, team_status) ── services/team/, as /v1/teams/* calls.
    registerTeamTools(mcp, storage, config, caller);

    // ── Tool: aimeat_organism_search ── (content search across readable workspaces)
    mcp.registerTool(
        'aimeat_organism_search',
        {
            description: descriptionFor('aimeat_organism_search'),
            inputSchema: zodShapeFor('aimeat_organism_search'),
            annotations: annotationsFor('aimeat_organism_search'),
        },
        async ({ organism_id, q, ws, archived }) => {
            const query = (q ?? '').trim();
            if (query.length < 2) return { content: [{ type: 'text' as const, text: 'Query must be at least 2 characters' }], isError: true };
            // The organism and the membership gate (an org agent or an active member):
            // services/organism-read/member.ts, which GET /v1/organisms/:id/search asks too.
            const gate = await organismMemberGate(storage, organism_id, { sub: agentGaii, owner: getOwnerName() });
            if (!gate.ok) return { content: [{ type: 'text' as const, text: gate.code === 'NOT_FOUND' ? 'Organism not found' : 'Not an active member of this organism' }], isError: true };
            const organism = gate.organism;
            // Caller identity for the workspace read gate: the full GAII (agent) resolves via same-owner.
            const { results, truncated, warning } = await searchOrganismContent(storage, config, organism, agentGaii, query, ws,
                { archived, reader: readerForAgent({ storage, config }, agentGaii) });
            return { content: [{ type: 'text' as const, text: JSON.stringify({ ...(warning ? { content_risk_warning: warning } : {}), query, results, total: results.length, truncated, archived: archived ?? 'exclude' }) }] };
        },
    );

    // ── Tool: aimeat_organism_archive ── (archive/unarchive content; read-only + hidden from AI)
    // The operation is services/organism/operations/archive-op.ts, the one POST /v1/organisms/:id/archive runs:
    // creator or admin by archiveRoleOf (an ATTACHED organism agent is a member there, and refused,
    // whoever its owner is), the target check, the fenced-space rule, the archive, the change event
    // and the organism timeline entry. This tool renders the answer as text.
    mcp.registerTool(
        'aimeat_organism_archive',
        {
            description: descriptionFor('aimeat_organism_archive'),
            inputSchema: zodShapeFor('aimeat_organism_archive'),
            annotations: annotationsFor('aimeat_organism_archive'),
        },
        async ({ organism_id, action, level, ws, namespace, key }) => {
            const session = caller();
            const out = await organismArchiveOp({ storage, config },
                { principal: session.principal, ownerName: getOwnerName(), roles: session.roles, scopes: session.scopes },
                organism_id, action, { level, ws, namespace, key });
            if (!out.ok) return { ...toolError(out.code, out.message) };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ action, level: out.level, [action === 'archive' ? 'archived' : 'restored']: out.count, root: out.root }) }] };
        },
    );

    // ── Tool: aimeat_workspace_comment ── (add a comment/thread reply to a record or document)
    mcp.registerTool(
        'aimeat_workspace_comment',
        {
            description: descriptionFor('aimeat_workspace_comment'),
            inputSchema: zodShapeFor('aimeat_workspace_comment'),
            annotations: annotationsFor('aimeat_workspace_comment'),
        },
        async ({ organism_id, ws, space, instance_id, body, anchor, parent_id, ai_provenance, ai_provenance_id }) => {
            if (typeof body !== 'string' || !body.trim()) return { content: [{ type: 'text' as const, text: 'A non-empty body is required' }], isError: true };
            // The organism and the comment gate: services/organism-read/comments.ts, which
            // POST /v1/organisms/:id/comments asks too.
            const gate = await commentWorkspace({ storage, config }, organism_id, { sub: agentGaii, owner: getOwnerName(), gaii: agentGaii }, ws);
            if (!gate.ok) return { content: [{ type: 'text' as const, text: gate.code === 'NOT_FOUND' ? 'Organism not found' : 'You cannot comment in this workspace' }], isError: true };
            // TARGET-058. A comment is discussion a person reads and answers — the same act as a
            // board reply, in a members-only room. The body is stored truncated to 10 000 chars, so
            // the hash is taken over the SAME slice that is stored: a record about bytes nobody kept
            // would never match a detection query.
            const held: AiProvenanceRecordRow[] = [];
            const aiProvenanceId = await provenanceForWrite(storage, {
                held,
                principal: agentGaii,
                // The session's own words: a declaration needs provenance:write there as well as
                // on the grant, as on every other write tool (aiprov E8).
                scopes: caller().scopes,
                content: body.slice(0, 10_000),
                declaredId: ai_provenance_id,
                declared: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.workspace_comment',
                surface: { visibility: 'private', humanAudience: true },
                labelPolicy: config.aiLabelPublic,
                nodeId: config.nodeId,
                baseUrl: config.baseUrl,
                enabled: config.aiProvenance,
            });
            let comment: WorkspaceComment;
            try {
                comment = await addComment(storage, organism_id, agentGaii, { ws, space, instanceId: instance_id, body, anchor, parentId: parent_id, aiProvenanceId, held, writer: caller().auth }, config);
            } catch (err) {
                if (err instanceof CommentRefused) return { ...toolError(err.code, err.message) };
                throw err;
            }
            return { content: [{ type: 'text' as const, text: JSON.stringify({ comment, ...(await writeProvenanceEcho(storage, config, aiProvenanceId)) }) }] };
        },
    );

    // ── Tool: aimeat_workspace_comments ── (list a target's thread)
    mcp.registerTool(
        'aimeat_workspace_comments',
        {
            description: descriptionFor('aimeat_workspace_comments'),
            inputSchema: zodShapeFor('aimeat_workspace_comments'),
            annotations: annotationsFor('aimeat_workspace_comments'),
        },
        async ({ organism_id, ws, space, instance_id }) => {
            // The organism and the comment gate: services/organism-read/comments.ts, which
            // GET /v1/organisms/:id/comments asks too.
            const gate = await commentWorkspace({ storage, config }, organism_id, { sub: agentGaii, owner: getOwnerName(), gaii: agentGaii }, ws);
            if (!gate.ok) return { content: [{ type: 'text' as const, text: gate.code === 'NOT_FOUND' ? 'Organism not found' : 'You cannot read this workspace' }], isError: true };
            const listed = await listComments(storage, readerForAgent({ storage, config }, agentGaii), organism_id, ws, space, instance_id);
            // The content risk marks travel with each comment; a held one's body is left out
            // (services/content/risk-read.ts).
            const rr = await riskForRead({ storage, config }, caller(), commentRiskItems(organism_id, ws, commentPrefix(organism_id, ws, space, instance_id), listed));
            const comments = listed.map((c, i) => withRisk(c as unknown as Record<string, unknown>, rr.items[i] ?? null, ['body']));
            return { content: [{ type: 'text' as const, text: JSON.stringify({ ...(rr.warning ? { content_risk_warning: rr.warning } : {}), comments, total: comments.length }) }] };
        },
    );

    // ── Tool: aimeat_workspace_comment_delete ── (author or creator/admin removes one comment)
    // Mirrors DELETE /v1/organisms/:id/comments/:commentId; both call deleteComment().
    mcp.registerTool(
        'aimeat_workspace_comment_delete',
        {
            description: descriptionFor('aimeat_workspace_comment_delete'),
            inputSchema: zodShapeFor('aimeat_workspace_comment_delete'),
            annotations: annotationsFor('aimeat_workspace_comment_delete'),
        },
        async ({ organism_id, ws, space, instance_id, comment_id }) => {
            // The organism read, the gate and the author rule: services/organism-read/comments.ts,
            // which DELETE /v1/organisms/:id/comments/:commentId calls too.
            const result = await deleteCommentIn({ storage, config }, organism_id,
                { sub: agentGaii, owner: getOwnerName(), gaii: agentGaii },
                { ws, space, instanceId: instance_id, commentId: comment_id });
            if (!result.ok) return { ...toolError(result.code, result.message) };
            emitChange('organisms');
            return { content: [{ type: 'text' as const, text: JSON.stringify({ deleted: comment_id }) }] };
        },
    );

    // ── Tool 6: aimeat_organism_create ──
    // Mirrors POST /v1/organisms. Membership is keyed by the BARE owner name (the canonical
    // convention used by the route + the workspace tools' membership gate) — NOT the full GHII.
    mcp.registerTool(
        'aimeat_organism_create',
        {
            description: descriptionFor('aimeat_organism_create'),
            inputSchema: zodShapeFor('aimeat_organism_create'),
            annotations: annotationsFor('aimeat_organism_create'),
        },
        async ({ name, description, type, join_policy, visibility, shape, lang, interests, location, max_members, member_visibility }) => {
            // Validation, the board, the record, the creator membership, the shape's workspaces and
            // the feed/timeline side effects are the shared writer's (services/organism/lifecycle.ts,
            // same call POST /v1/organisms makes).
            const result = await createOrganismRecord({ storage, config }, getOwnerName(), {
                name, description, type, joinPolicy: join_policy, visibility, shape, lang,
                interests, location, maxMembers: max_members, memberVisibility: member_visibility,
                // A public organism asks the node's publish gate, as POST /v1/organisms does.
                publishGate: { caller: caller() },
            });
            if (!result.ok) return { content: [{ type: 'text' as const, text: result.message }], isError: true };
            const record = result.organism;
            emitResourceListChanged(agentGaii);
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        created: true,
                        organism: { id: record.id, name: record.name, board_id: record.boardId, visibility: record.visibility, join_policy: record.joinPolicy },
                        ...(result.workspaces ? { workspaces: result.workspaces, workspaces_not_created: result.workspacesNotCreated ?? [] } : {}),
                        ...(result.publishRequest ? { publish_request: result.publishRequest } : {}),
                        ...(result.warnings ? { warnings: result.warnings } : {}),
                    }),
                }],
            };
        },
    );

    const ownerOf = () => localAccountName(agentGaii);

    // ── Tool: aimeat_organism_update ──
    // Mirrors PUT /v1/organisms/:id. Creator/admin updates meta fields and/or the free-form README
    // (a markdown body stored as organism.{id}.meta.readme, shown at the top of the organism home).
    // The README is the primary agent-fill target — distinct from the short description and the
    // deterministic structure overview/mindmap.
    mcp.registerTool(
        'aimeat_organism_update',
        {
            description: descriptionFor('aimeat_organism_update'),
            inputSchema: zodShapeFor('aimeat_organism_update'),
            annotations: annotationsFor('aimeat_organism_update'),
        },
        async ({ organism_id, name, description, readme, interests, join_policy, visibility, agent_access, access_requests, join_apps, location, max_members, member_visibility, agent_policy }) => {
            // The read and the owner-or-admin rule: services/organism-read/manager.ts, which
            // PUT /v1/organisms/:id asks too.
            const gate = await organismForManager(storage, organism_id, { owner: getOwnerName() });
            if (!gate.ok) return { content: [{ type: 'text' as const, text: gate.code === 'NOT_FOUND' ? 'Organism not found' : 'Only the creator or an admin can update this organism' }], isError: true };
            const organism = gate.organism;
            // Shared with PUT /v1/organisms/:id (services/organism/lifecycle.ts): the field
            // validation, the record update and the README key. An unrecognised join_policy or
            // visibility is refused here rather than dropped, so "updated" means it was.
            const result = await updateOrganismRecord({ storage, config }, organism, {
                name, description, readme, interests, joinPolicy: join_policy, visibility,
                location, maxMembers: max_members, memberVisibility: member_visibility,
                // An MCP session is always an agent, never the person in person.
                agentAccess: agent_access, callerIsPerson: false,
                accessRequests: access_requests,
                joinApps: join_apps,
                // The organism's AI rules (services/place/agent-policy-set.ts).
                agentPolicy: agent_policy,
                // Making it public asks the node's publish gate, as PUT /v1/organisms/:id does.
                publishGate: { caller: caller() },
            });
            // A change of the AI rules that waits for a person reads `CODE: message`, with the code
            // the REST route answers; the older refusals keep their sentence.
            if (!result.ok && result.code.startsWith('AGENT_APPROVAL_')) return { ...toolError(result.code, result.message) };
            if (!result.ok) return { content: [{ type: 'text' as const, text: result.message }], isError: true };
            emitResourceUpdated(agentGaii, `aimeat://organisms/${encodeURIComponent(organism_id)}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({
                updated: true, organism_id, name: result.organism.name, visibility: result.organism.visibility, readme_set: result.readmeSet,
                ...(result.agentPolicy ? { agent_policy: result.agentPolicy } : {}),
                ...(join_apps !== undefined ? { join_apps: result.organism.joinApps ?? [] } : {}),
                ...(result.publishRequest ? { publish_request: result.publishRequest } : {}),
                ...(result.warnings ? { warnings: result.warnings } : {}),
            }) }] };
        },
    );

    // ── Tool 7: aimeat_organism_export ──
    mcp.registerTool('aimeat_organism_export', { description: descriptionFor('aimeat_organism_export'),
        inputSchema: zodShapeFor('aimeat_organism_export'),
        annotations: annotationsFor('aimeat_organism_export') },
        async ({ organism_id }) => {
            const ownerName = ownerOf();
            // Any active member: the bundle holds only what the member reads live. The read and the
            // rule are services/organism-read/manager.ts, which GET /v1/organisms/:id/export asks too.
            const gate = await organismForActiveMember(storage, organism_id, { owner: ownerName });
            if (!gate.ok) return { content: [{ type: 'text' as const, text: gate.code === 'NOT_FOUND' ? 'Organism not found' : 'Only an active member of the organism can export it.' }], isError: true };
            const { buffer, filename, workspaces, leftOut, truncated } = await exportOrganism(storage, config, {
                orgId: organism_id, exporterGaii: `${ownerName}@${config.nodeId}`,
                // Who is actually asking: the bundle READS as the owner, and deciding workspace
                // access with that identity skipped the ecosystem data-area gate (secaudit 2026-10).
                callerSub: caller().principal, exportedAt: new Date().toISOString(),
                reader: readerForAgent({ storage, config }, agentGaii),
            });
            if (buffer.length > 1_500_000) return { content: [{ type: 'text' as const, text: `Organism too large for inline export (${buffer.length} bytes) — download it from the UI/REST instead.` }], isError: true };
            return { content: [{ type: 'text' as const, text: JSON.stringify({ filename, size_bytes: buffer.length, workspaces, zip_base64: buffer.toString('base64'), ...(leftOut.length ? { left_out: leftOut } : {}), ...(truncated.length ? { truncated } : {}) }) }] };
        });

    // ── Tool 8: aimeat_organism_import ──
    mcp.registerTool('aimeat_organism_import', { description: descriptionFor('aimeat_organism_import'),
        inputSchema: zodShapeFor('aimeat_organism_import'),
        annotations: annotationsFor('aimeat_organism_import') },
        async ({ zip_base64, preview, people, team }) => {
            const ownerName = ownerOf();
            const buf = Buffer.from(zip_base64, 'base64');
            if (!buf.length) return { content: [{ type: 'text' as const, text: 'zip_base64 is empty or invalid.' }], isError: true };
            // The importer's choices, read as POST /v1/organisms/import reads them (services/team/transfer.ts, T12).
            const options = parseTransferOptions({ people, team });
            try {
                if (preview === true) {
                    return { content: [{ type: 'text' as const, text: JSON.stringify(await previewOrganismImport(config, buf, options)) }] };
                }
                const session = caller();
                const result = await importOrganism(storage, config, {
                    importerGaii: `${ownerName}@${config.nodeId}`, importerOwner: ownerName,
                    // The session's own facts: the restore applies the write rules the archive's
                    // keys and levels would otherwise skip (secaudit 2026-10).
                    caller: {
                        principal: session.principal, targetGaii: `${ownerName}@${config.nodeId}`,
                        owner: session.owner, roles: [...session.roles], scopes: [...session.scopes],
                    },
                    zip: buf, options,
                });
                emitResourceListChanged(agentGaii);
                return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
            } catch (e) {
                if (e instanceof ZipSecurityError) {
                    const inc = await recordSecurityIncident(storage, config, { type: 'zip_import', code: e.code, actorGhii: `${ownerName}@${config.nodeId}`, actorName: ownerName, detail: e.message, source: 'organism_import_mcp', blob: buf });
                    return { content: [{ type: 'text' as const, text: `Upload rejected by safety checks (${e.code}) and quarantined for review (incident ${inc.id}).` }], isError: true };
                }
                return withCaughtError({ content: [{ type: 'text' as const, text: (e as Error).message || 'Import failed' }], isError: true }, e);
            }
        });
}
