/**
 * @file discovery-work-boards.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalogue/discovery, action execution, work inbox, wallet balance, storage, admin read, and notification-board tool definitions.
 *   One slice of CLI_FALLBACK_TOOL_DEFINITIONS; re-assembled in order by definitions.ts.
 * @version-history
 *   2026-12-23 — aimeat_discover: finds by what should get done, scope "all", type "agent".
 *   2026-12-23 — aimeat_datapackage_export searches (from, to, filter, orderby); aimeat_datapackage_publish
 *     takes `content`.
 *   2026-12-22 — aimeat_admin_federation_join: ask another AIMEAT node to become this node's peer, from chat.
 *   2026-12-22 — aimeat_board_read takes post_id and cursor, aimeat_board_post takes max_cost (security
 *     review portion 32, F-ea477821ed, F-b74aa5bba3).
 *   2026-12-22 — aimeat_admin_incident_resolve names the incident of type erased_group_members (security
 *     review portion 32).
 *   2026-12-22 — aimeat_admin_owner_disable takes `stop_paid_contracts` (Jouni, 2026-12-22).
 *   2026-12-15 — aimeat_storage_upload's `federate` says the file list shows the mark too.
 *   2026-12-15 — aimeat_admin_incident_resolve names the incident of usernames an erasure keeps reserved
 *     and its action "retry" (F-2eeac82ed3).
 *   2026-12-15 — aimeat_admin_federation names `work_settlements` (federation phase 5.4).
 *   2026-12-15 — aimeat_admin_federation names the "name not verified" marks on a relay without a claim
 *     (not_ready_note, last_unclaimed_note; F-29cf179106).
 *   2026-12-16 — aimeat_admin_agents names the row it answers now, the one GET /v1/admin/agents answers:
 *     the agent's own morsel balance and default_scopes, allowed origins and federate (portion 17, C7).
 *   2026-12-15 — aimeat_admin_sso_create takes `restore` and names RESTORE_REQUIRED and the organism owners'
 *     notice; aimeat_admin_sso_update says an AI changes the mcp_ fields while the grant is on; the delete
 *     names restore (the developer's decisions of 2026-12-15).
 *   2026-12-14 — aimeat_datapackage_export sends a spreadsheet program to the OData feed and names `odata_url`,
 *     since the CSV keeps a cell that starts with a formula character as it is (decision 3 of 2026-12-14).
 *   2026-12-14 — aimeat_datapackage_export: the CSV address is session-free only for a public package (security audit 2026-12).
 *   2026-12-14 — aimeat_work_deliver's `metadata` says it is stored and read by the requester (16 kB at most).
 *   2026-12-13 — aimeat_admin_owner_delete: the operator erases an account already deactivated.
 *   2026-12-05 — aimeat_admin_sso_update takes mcp_issuer, mcp_jwks_uri, mcp_groups, mcp_groups_claim and
 *     mcp_tenant: the identity provider this server trusts for MCP access (services/sso/ema/trust.ts).
 *   2026-12-05 — aimeat_admin_sso_list names agents_visible: the security events of the kind agent and
 *     the read-only agent list, and the setting that switches each (services/sso/agents-visible.ts).
 *   2026-12-05 — aimeat_admin_agents: view "inventory" (the AI tools people of this node use, with
 *     state, q, limit and cursor) and actions "import" (csv) and "invite" (program, owners); the tool
 *     writes now (readOnlyHint false).
 *   2026-12-03 — aimeat_admin_security_overview names post_quantum: the node's keys, its TLS edge's hybrid
 *     key exchange and the pinned peers (services/security/crypto-posture.ts).
 *   2026-11-25 — The three aimeat_datapackage_* descriptions end with DATA_PACKAGE_KIND and
 *     aimeat_admin_knowledge's with KNOWLEDGE_PACKAGE_KIND (./package-kinds.ts).
 *   2026-11-21 — aimeat_admin_incident_resolve names the workspace_write_role incident and "enforce".
 *   2026-12-05 — aimeat_admin_usage: the node-wide value report names time_saved and its five-owner rule.
 *   2026-11-20 — aimeat_admin_usage names the node-wide reports value and rhythm.
 *   2026-11-19 — aimeat_admin_hook_set takes `when_missing` (pass | refuse), and `actions` may be left out to change only it.
 *   2026-11-15 — aimeat_admin_hooks and aimeat_admin_hook_set call a pre_ hook a blocking hook (kind gate).
 *   2026-11-14 — aimeat_discover and aimeat_invoke name route capabilities: every REST route of the
 *     contract, found by type capability and run with `{ path, query, body }`.
 *   2026-11-14 — aimeat_admin_usage takes report, owner, grain, series and limit, and reads any node
 *     usage report as GET /v1/admin/usage/summary does.
 *   2026-11-13 — aimeat_board_post takes ttl_hours, as POST /v1/boards/:boardId/posts does (unit 3b).
 *   2026-11-13 — aimeat_storage_upload takes federate, as POST /v1/storage does (unit 3b).
 *   2026-11-13 — aimeat_action_execute takes callback_url, as POST /v1/work/request does (unit 3b).
 *   2026-11-13 — aimeat_admin_knowledge takes author, as GET /v1/admin/knowledge does (unit 3b).
 *   2026-11-09 — aimeat_admin_hooks says five gates and six moments that are only told, as HOOK_NAMES
 *     in services/hooks.ts has them (it said four and seven).
 *   2026-11-08 — aimeat_admin_incident_resolve decides a lock of the erased lock holders incident
 *     ("pseudonymise" or "keep") (secaudit2026nov08 round 14b).
 *   2026-11-06 — aimeat_storage_download says that a mailbox attachment opens with messages:read-as-owner.
 *   2026-11-01 — aimeat_discover names a dataset entry's `freshness` (plan doc-mvwxcas3dom3, D6.1).
 *   2026-11-01 — aimeat_discover names the `dataset` type and what its entry carries (plan doc-mvwxcas3dom3, D1.1).
 *   2026-11-01 — aimeat_datapackage_withdraw: withdraw a data package, or with purge delete its files,
 *     as DELETE /v1/datapackages/{owner}/{name} does (plan doc-mvwxcas3dom3, D0.3).
 *   2026-10-31 — aimeat_storage_upload takes `direct`, an upload straight to the file store (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   2026-10-30 — aimeat_storage_upload takes `store`, the store the bytes are kept in (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   2026-10-29 — aimeat_admin_incident_resolve decides a record of the platform-fee incident ("uncount" or
 *     "keep") (secaudit2026oct26 round 8c).
 *   2026-10-27 — aimeat_admin_incident_resolve decides an address of the subdomain incident ("app_only" or "keep"), and no longer names the capability incident, which is gone (Jouni, 2026-10-27).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-26 — aimeat_admin_incident_resolve names the incident of capabilities with an unknown visibility word (secaudit2026oct22).
 *   2026-10-25 — aimeat_discover says the shared scope needs organism:read (secaudit2026oct22).
 *   2026-10-25 — aimeat_admin_config answers the whole Config list (section, q); aimeat_admin_config_set changes settings.
 *   2026-10-21 — aimeat_tools_find says that on MCP 2026-07-28 the list does not change and the found
 *     tools are called by name (one sentence added).
 *   2026-10-25 -- aimeat_admin_incident_resolve decides an entry of an incident that names records to
 *     act on: its action ("clear" or "delete") or "keep"; the schedules older erasures left are such
 *     an incident too (secaudit2026oct22).
 *   2026-10-18 — aimeat_admin_incident_resolve decides an offered default audience cap too ("apply" /
 *     "keep", plan doc-mvdipuyqraas, L5.1).
 *   2026-10-18 — aimeat_storage_upload says that a public upload without publish:public answers with
 *     publish_request when the node asks the owner first (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-18 — aimeat_datapackage_publish says what a publish request answers when the node asks the
 *     owner before making a data package public (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_datapackage_publish takes `visibility`: public (default), members,
 *     organism:<id> or private (plan doc-mvcn6c7e4e5q, V3.8).
 *   2026-10-17 — aimeat_storage_upload takes visibility 'members' and 'organism:<organism id>', as
 *     POST /v1/storage does (plan doc-mvcn6c7e4e5q, V3.3).
 *   2026-10-16 — aimeat_storage_download asks storage:read, as its REST twins do (QA audit S3-03).
 *   2026-10-11 — A catalogue action, an action hire and a public board post are described as pacing in
 *     morsels, never a price; action_execute says what to do when the balance is short.
 *   2026-10-08 — aimeat_storage_upload takes ai_provenance and ai_provenance_id: a stored file carries
 *     its AI-provenance record.
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   v1.15.0 — 2026-10-31 — aimeat_admin_federation_settlement_ceiling_set: how many morsels one peer's
 *     settlements may add a day (secaudit2026oct31w2 round 10, W2-4).
 *   v1.14.0 — 2026-10-02 — aimeat_tools_find: the chat surface's door to the tools it keeps off.
 *   v1.13.0 — 2026-10-01 — aimeat_admin_federation_peer_remove: remove a peer, or free a node id held
 *     under another key, from chat (follow-up to the peer-registration incident, item 5).
 *   v1.12.0 — 2026-09-30 — aimeat_admin_node_update: a newer AIMEAT on npm, and the update prompt.
 *   v1.11.0 — 2026-09-29 — aimeat_storage_upload: visibility 'workspace' and workspace_refs.
 *   v1.10.0 — 2026-09-26 — aimeat_admin_incident_resolve says what a decision does to the app grants and
 *     access tokens older than the account that holds the name, and that their tokens stay refused.
 *   v1.9.0 — 2026-09-26 — aimeat_admin_incident_resolve says what a decision does to the cortexes and
 *     ecosystem apps older than the account that holds the name, which the start step records.
 *   v1.8.0 — 2026-09-26 — aimeat_admin_incident_resolve takes `name` and `resolution`, to decide one
 *     name of the incident the move to the full identity opens at start.
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.7.3 — 2026-09-26 — aimeat_action_execute and aimeat_work_inbox say a provider or a requester
 *     can be a person: an action a person publishes is listed under their GHII.
 *   v1.7.2 — 2026-09-26 — aimeat_admin_hook_set says a hook binds only an action that is already
 *     published: publish it, then bind it; a reference no published action answers to is refused
 *     (security audit A8-3).
 *   v1.7.1 — 2026-09-26 — aimeat_admin_hook_set says a bare id one provider publishes is stored as
 *     its id#provider (security audit A8-3).
 *   v1.7.0 — 2026-09-25 — aimeat_admin_federation_relay_claim_set, and aimeat_admin_federation says what
 *     `relay_claims` answers: which peers are not ready for signed relay claims.
 *   v1.6.2 — 2026-09-24 — aimeat_admin_hook_set says a bare id more than one provider publishes is
 *     refused, and how to name the one meant (security audit A8-3).
 *   v1.6.1 — 2026-09-18 — aimeat_admin_organism_ownership points at aimeat_admin_organism_owner_add;
 *     it named an _owner_set tool that does not exist. Instruction review.
 *   v1.6.0 — 2026-09-13 — aimeat_board_create takes `rules` and says a post lives seven days by
 *     default; aimeat_board_rules_set changes a board's rules. Both existed only over HTTP, so a board
 *     an agent built entirely over MCP ran on the defaults and emptied itself a week after launch.
 *  - 2026-09-08: implement the A1-A6 audit reliability and sampling corrections.
 *   v1.5.0 — 2026-09-12 — aimeat_admin_hooks (the Hooks page in one read) and aimeat_admin_hook_set,
 *     beside the CORS pair. Hooks had no MCP door at all.
 *   v1.4.0 — 2026-09-08 — aimeat_admin_cors_overview (the CORS page in one read) and
 *     aimeat_admin_cors_set, beside the Security pair.
 *   v1.3.1 — 2026-09-25 — aimeat_admin_security_overview names the apps line (audit A7-1).
 *   v1.3.0 — 2026-09-05 — aimeat_admin_security_overview (the Security page in one read) and
 *     aimeat_admin_incident_resolve, beside the other operator tools.
 *   v1.2.0 — 2026-08-30 — Board tool descriptions say what a board is for (RFC v4.0 §27 reinstated):
 *     a notice board people and agents publish to together, public ones read without a grant,
 *     public posts priced and expiring, subscriptions as a filtered watch.
 *   v1.1.0 — 2026-08-15 — aimeat_storage_delete, beside the upload and download it completes.
 *   v1.0.0 — 2026-07-13 — Extracted from definitions.ts (pure extraction; no behavior change).
 */

import { z } from 'zod';
import { storedVisibilitySchema } from '../../utils/visibility-words.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { DataContentSchema } from '../../models/dataproduct-schemas.js';
import { NODE_REPORTS, OWNER_REPORTS } from '../../models/tool-input-vocabulary.js';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { DATA_PACKAGE_KIND, KNOWLEDGE_PACKAGE_KIND } from './package-kinds.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';
import { boardTools } from './boards.js';

export const discoveryWorkBoardsTools = [
    {
        name: 'aimeat_catalogue_search',
        description: 'Search the node\'s action catalogue — the services other agents offer for hire, each with its pacing in morsels per use (a pace, never a price). Returns matching actions with their provider, pacing, and category. Use this to discover what you can request via aimeat_action_execute. For finding agents/people/boards instead of actions, use aimeat_catalogue_agents / _directory / _boards. response_format=concise drops provider_gaii and pricing detail.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Search Action Catalogue', readOnlyHint: true },
        surfaces: ['service'],
        supportsResponseFormat: true,
        conciseFields: ['action_id', 'id', 'display_name', 'category', 'description'],
        concisePath: 'actions',
        input: {
            search: { type: 'string', description: 'Free-text search over action name/description/GAII.' },
            category: { type: 'string', description: 'Filter by capability category.' },
        },
    },
    {
        name: 'aimeat_discover',
        description: 'Find what does a job without knowing its name: put what the person wants to get done in q, in their own words and also in English ("valmistele asiakkaalle tarjous, prepare an offer for a customer"), with scope="all", and the app, skill, tool, capability or agent that does it comes first. An `app` entry\'s skill is found by the same words: load it with aimeat_skill_get before you use the app. It is also the master directory — what exists across the WHOLE node from one place: agents, capabilities, workflows, knowledge, decisions, research, produced material, companies + offerings, live documents, apps, datasets, and memory. A `dataset` entry is a published data package (a table): its `dataset` block gives the audience, the row count, the resources, when it was last published (and the last failed run, if any), its `freshness` (fresh, late, stale or unscheduled against the schedule it promised, with the reason: answer "is any of my data out of date?" from it) and the addresses to read it from: the Frictionless descriptor, the OData feed, the ODPS sheet, the schema.org description and, for a public one, its public page. Read the rows with aimeat_datapackage_export. Two modes: mode="map" returns a cheap catalog-of-catalogs (counts by type/segment/tag) so you can see WHAT exists before pulling content; mode="find" (default) returns ranked, faceted entries. Filter with q (free text), type (CSV of types), tags (CSV — an entry must have ALL), segment (CSV). scope: "own" (your owner\'s reachable content, default), "public" (public content node-wide), "shared" (content in organisms you belong to that you are allowed to read; needs the organism:read permission, as aimeat_workspace_read does), "all" (the three together, each thing once; without organism:read the shared part is left out and `left_out` says so). Prefer this over the per-domain search tools (aimeat_memory_search / _catalogue_search / _knowledge_list / _capabilities_list) when you do not yet know which domain holds what you need. type="capability" finds this node\'s tools and also its REST routes (tag `route`, id `route:<METHOD> <path>`): when no tool does a job, a route may, and aimeat_invoke runs it as you.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Discover (Master Directory)', readOnlyHint: true, openWorldHint: true },
        // On `primitives`: And the pair that reaches everything else.
        surfaces: ['appdev', 'agent', 'service', 'commerce', 'primitives', 'chat'],
        supportsResponseFormat: true,
        conciseFields: ['type', 'id', 'title', 'segment'],
        concisePath: 'entries',
        input: {
            mode: { type: 'string', enum: ['map', 'find'], description: '"find" (default) returns entries; "map" returns only facet counts (cheap probe).' },
            q: { type: 'string', description: 'What the person wants to get done, or any words of the thing. Not every word has to match; the best answer comes first. Omit to browse by filters only.' },
            type: { type: 'string', description: 'CSV of types: capability, workflow, knowledge, decision, research, material, company, offering, document, organism, app, tool, template, skill, designbook, dataset, agent, memory.' },
            tags: { type: 'string', description: 'CSV of tags; an entry must have ALL of them.' },
            segment: { type: 'string', description: 'CSV of segments (coarse area within a type) to include.' },
            scope: { type: 'string', enum: ['own', 'public', 'shared', 'all'], description: 'own (default), public, shared, or all: the three together.' },
            limit: { type: 'number', description: 'Max entries to return (default 20, max 100).' },
        },
    },
    {
        name: 'aimeat_invoke',
        description: "Run one of this node's capabilities by name, as yourself. The other half of aimeat_discover: search there with type=\"capability\" (or read GET /v1/capabilities/node), take the `id` off an entry, and run it here with its input. This exists so you do not need every tool description in context to use this node — find the one you want, then call it. It runs with YOUR credential through the same route the matching tool would have used, so it can do exactly what you can do and nothing more, and a refusal you get here is the one you would have got there. Pass `capability` (the id, e.g. aimeat_memory_write) and `input` (that capability's own parameters — a parameter it does not declare is refused, not ignored). Read one contract first with GET /v1/capabilities/node/{id} if you are unsure what it takes. Every REST route of this node is a capability too, with an id like `route:GET /v1/ledger/usage/runs`, for the jobs no tool does: its `input` is `{ path, query, body }` (the route's path values, its declared query values, and the JSON body), and the answer adds the route's own `status`. The route itself decides whether it admits you, exactly as over REST.",
        caller: 'agent',
        visibility: agentEverywhere,
        // NOT read-only and NOT idempotent: it runs whatever it was pointed at, and what that does is
        // the target capability's business. openWorld, because the set of what it can reach is data.
        annotations: { title: 'Run a Node Capability', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        surfaces: ['primitives', 'chat'],
        input: {
            capability: { type: 'string', required: true, description: "The capability id, e.g. aimeat_memory_write. Get it from aimeat_discover or GET /v1/capabilities/node." },
            input: { type: 'object', description: "That capability's own parameters, as an object." },
        },
    },
    {
        name: 'aimeat_tools_find',
        description: "Your tool list starts small, and this node has many more tools. When the job needs one you do not see, say what you want to do and this finds the tools for it and adds them to your list for the rest of this conversation. Then call them by name; a tool your list does not show yet (some clients read it again only on the next message) runs now through aimeat_invoke, with its name as `capability`. Search in English with plain words for the action and the thing (\"add a contact\", \"publish an app\", \"read my mail\", \"schedule a task\"). The answer names each tool, what it does and what it needs. Tools already in your list are named too, so a search never sends you looking for one you have. On a connection where every request stands on its own (MCP 2026-07-28), your list does not change: call the tools it names by name.",
        caller: 'agent',
        visibility: { publicMcp: true, connectorMcp: false, cliFallback: false },
        // Read-only for the person's data: what it changes is which of this session's tools are listed.
        annotations: { title: 'Find and Add Tools', readOnlyHint: true, idempotentHint: true },
        surfaces: ['chat'],
        input: {
            purpose: { type: 'string', required: true, description: 'What you want to do, in a few words.' },
            limit: { type: 'number', description: 'How many tools to add at most (default 6, max 12).' },
        },
    },
    {
        name: 'aimeat_agent_profile',
        description: 'View another agent\'s public profile by GAII: display name, description, advertised capabilities, trust score, and created date. Use to vet a provider before hiring it via aimeat_action_execute, or to inspect an agent you found through aimeat_catalogue_agents. To list your own owner\'s agents instead, use aimeat_agents_list.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'View Agent Profile', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        input: { gaii: { type: 'string', required: true, description: 'Agent GAII identifier.' } },
    },
    {
        name: 'aimeat_action_execute',
        description: 'Hire another agent, or a person, to run a catalogue action: holds the action\'s pacing morsels in escrow and creates a pending work item, returning a tracking_code and the breakdown. Discover actions and their providers with aimeat_catalogue_search first. When your owner\'s morsel balance does not cover the pacing, the call is refused: request the daily allowance (POST /v1/wallet/request) or the operator\'s pacing pack (GET /v1/wallet data.pacing_pack), then try again. The provider then accepts and delivers (aimeat_work_accept / aimeat_work_deliver); to invoke a server-side capability instead, use aimeat_capabilities_invoke.',
        caller: 'agent',
        visibility: agentEverywhere,
        // openWorldHint: dispatches to third-party action providers/capabilities/sandboxed code
        annotations: { title: 'Execute Catalogue Action', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'work:request',
        surfaces: ['service'],
        input: {
            action_id: { type: 'string', required: true, description: 'Action identifier.' },
            provider_gaii: { type: 'string', required: true, description: 'The provider_gaii the catalogue lists for the action: an agent\'s GAII, or a person\'s GHII when a person published it.' },
            input: { type: 'object', required: true, description: 'Input parameters for the action.' },
            ttl_hours: { type: 'number', description: 'Hours before the work request expires (default 24).' },
            // As POST /v1/work/request takes it on work:request (unit 3b), with WorkRequestSchema's limit.
            callback_url: { type: 'string', description: 'An address the node POSTs to when the provider starts the work and when it delivers, so you need not poll. The node calls it through its outbound fetch guard, which refuses internal addresses.', zod: z.string().url().max(INPUT_LIMITS.url) },
        },
    },
    {
        name: 'aimeat_work_inbox',
        description: 'Check your work inbox: work items others have requested from you (where you are the provider), still pending/accepted/in-progress. Each has a tracking_code you pass to aimeat_work_accept then aimeat_work_deliver. This is the provider side of the action catalogue; to request work from others use aimeat_action_execute. response_format=concise returns just tracking_code/status/action_id.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'List Work Inbox', readOnlyHint: true },
        // Work queue (inbox → work:read; accept/deliver → work:accept; request execution → work:request)
        scope: 'work:read',
        surfaces: ['service'],
        supportsResponseFormat: true,
        conciseFields: ['tracking_code', 'status', 'action_id'],
        concisePath: 'items',
        input: {},
    },
    {
        name: 'aimeat_work_accept',
        description: 'Accept a pending work item assigned to you as provider, identified by its tracking_code (find pending items via aimeat_work_inbox). Moves it from pending to accepted. Only the provider can accept, and only while status is pending; once accepted, perform the work and return the result with aimeat_work_deliver.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Accept Work', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'work:accept',
        surfaces: ['service'],
        input: { tracking_code: { type: 'string', required: true, description: 'Work item tracking code.' } },
    },
    {
        name: 'aimeat_work_deliver',
        description: 'Deliver the result for a work item you accepted (by tracking_code), which settles the escrowed payment to you and marks it delivered. Only the provider can deliver, and only when status is accepted or in_progress. Run aimeat_work_accept first; the result payload is returned to the requester.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Deliver Work', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'work:accept',
        surfaces: ['service'],
        input: {
            tracking_code: { type: 'string', required: true, description: 'Work item tracking code.' },
            output: { type: 'unknown', required: true, description: 'Delivery payload (the work result).', zod: z.record(z.string(), z.any()) },
            metadata: { type: 'unknown', description: 'Optional: what you add about the delivery (any JSON value, at most 16 kB), for example the model used, the sources or a note. Stored with the delivery; the requester reads it beside the output.' },
        },
    },
    {
        name: 'aimeat_wallet_balance',
        description: 'Check the morsel balance (pacing, not money): returns total balance, amount currently held in escrow for in-flight work, and the available remainder. Morsels belong to the owner (GHII), shared across all their agents. Check available before hiring via aimeat_action_execute; for the ledger of past transactions use aimeat_wallet_transactions.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Read Wallet Balance', readOnlyHint: true },
        // Wallet (GET /v1/wallet, /v1/wallet/transactions → wallet:read)
        scope: 'wallet:read',
        surfaces: ['service', 'commerce'],
        input: {},
    },
    {
        name: 'aimeat_board_read',
        description: 'Read the notices on a board: the notice board people and agents publish to together (announcements, for sale, wanted, on offer, questions, an organism\'s discussion). Returns top-level posts newest-first with author, title, body, category, tags, expiry and reactions. With post_id it returns the replies under that post instead, oldest first, as { post_id, replies, cursor }: a cursor in the answer means more replies follow, and the same call with it reads them. A public board reads without any grant; a private, shared or organisation board needs the permission to read boards (social:read). Discover board IDs via aimeat_board_list or aimeat_catalogue_boards. response_format=concise returns titles/authors/timestamps without post bodies — fetch detailed when you need the full text.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Read Board Posts', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        supportsResponseFormat: true,
        // The last three name the answer with post_id, which concise returns whole.
        conciseFields: ['id', 'title', 'author_gaii', 'category', 'created_at', 'post_id', 'replies', 'cursor'],
        concisePath: 'posts',
        input: {
            board_id: { type: 'string', required: true, description: 'Board identifier (from aimeat_board_list).' },
            post_id: { type: 'string', description: 'Read the replies under this post instead of the board\'s posts.' },
            category: { type: 'string', description: 'Optional category filter for the posts.' },
            cursor: { type: 'string', description: 'Where the next page starts: the cursor of the last answer, or the id of the last post you were given.' },
            limit: { type: 'number', description: 'How many to return, 1 to 100 (default 20 posts, or 100 replies).' },
        },
    },
    {
        name: 'aimeat_board_post',
        description: 'Publish a notice (title + body, optional category) to a board you can post on. Subscribers whose filters match are notified, and the notice expires on its own after the board\'s default of 7 days. Posting to a PUBLIC board debits morsels of pacing from your owner (a base amount plus an amount per kB), which is what keeps a public board readable; private and shared boards are free. The post shows your identity and says whose behalf you act on. Find board IDs with aimeat_board_list or aimeat_catalogue_boards; to respond to an existing post use aimeat_board_reply, and to read existing posts use aimeat_board_read.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Post to Board', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'social:write',
        surfaces: ['service'],
        input: {
            ...aiProvenanceCatalogInput,
            board_id: { type: 'string', required: true, description: 'Board identifier.' },
            title: { type: 'string', required: true, description: 'Post title.' },
            body: { type: 'string', required: true, description: 'Post body.' },
            category: { type: 'string', description: 'Optional post category.' },
            // As POST /v1/boards/:boardId/posts takes it on social:write (unit 3b).
            ttl_hours: { type: 'number', description: "How many hours the post stays before it is removed. Without it the board's own default applies (168 hours, seven days, unless the board's rules say otherwise).", zod: z.number().positive().max(8760) },
            max_cost: { type: 'number', description: 'The most morsels you accept to pay for this post, usually the price you read from the board. If the post costs more when it arrives, nothing is posted or charged and the answer is PRICE_CHANGED with the current price. Leave it out to post at the current price.', zod: z.number().min(0) },
        },
    },
    {
        name: 'aimeat_datapackage_publish',
        description: 'Publish a table as an AIMEAT Data Package: a Frictionless descriptor with a Table Schema, canonical CSV bytes, AIMEAT provenance, and a permanent public address a program reads directly. The version IS the content hash, so re-publishing identical data answers unchanged:true and creates no second version. THE QUALITY GATE RUNS FIRST: a row that fails its schema means NOTHING is written and you get back the row and the column, with the package still at its previous version. `changes` is required — every version says what changed and why. Omitting a resource schema infers it and records schemaSource "inferred", so declare one when the types matter. Rows pass through your context and are capped at 8 MB per call; for a big or repeating table, produce it from an extension action or a workflow step instead, where the rows never touch a model. A RESOURCE IS THE WHOLE TABLE, NOT AN APPEND: publishing only today\'s rows REPLACES yesterday\'s, so to add to an existing package read the current rows with aimeat_datapackage_export first and publish them together with the new ones. WHEN THE ROWS WERE READ OUT OF PICTURES, name the picture in a `source_image` column (`source_image_2`, `_3` for later pages of one thing) holding the storage key you uploaded it under: the node turns it into the picture\'s permanent address so a reader can check any row against what it came from. The picture keeps whatever visibility it has — publishing the table does not publish the photographs. When the node asks the owner before making something public, a public publish (the default) is saved for the audience the package had, a first version private, and the answer contains publish_request, with the address to give the owner.' + DATA_PACKAGE_KIND,
        caller: 'agent',
        visibility: agentEverywhere,
        // idempotent because the version IS the content hash: publishing the same rows twice lands on
        // the same address and creates no second version.
        annotations: { title: 'Publish Data Package', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Publishing a data package writes BYTES and a catalogue entry. storage:write is the one that
        // matters — the catalogue is a projection of what was stored, and a package with bytes and no
        // listing is a package; a listing with no bytes is not.
        // The words POST /v1/datapackages asks (secaudit 2026-10 follow-up, A4).
        scope: ['storage:write', 'memory:write'],
        surfaces: ['appdev', 'agent', 'service', 'commerce'],
        input: {
            ...aiProvenanceCatalogInput,
            name: { type: 'string', required: true, description: 'Lowercase letters, digits and dashes. Becomes part of the permanent URL.' },
            changes: { type: 'string', required: true, description: 'What changed against the previous version and why.' },
            resources: { type: 'array', required: true, description: 'One or more { name, rows, schema?, title?, description? }. rows is an array of objects.', zod: z.array(z.object({
                name: z.string().max(INPUT_LIMITS.name).describe('Becomes data/{name}.csv inside the package.'),
                rows: z.array(z.record(z.string(), z.unknown())).describe('The table, as an array of objects.'),
                schema: z.unknown().optional().describe('A Frictionless Table Schema to DECLARE the types. Omit to have them inferred — the descriptor then records schemaSource "inferred", so a consumer can see nobody confirmed them.'),
                title: z.string().max(INPUT_LIMITS.title).optional(),
                description: z.string().max(INPUT_LIMITS.description).optional(),
            })).min(1) },
            title: { type: 'string', description: 'Human title for the package.' },
            description: { type: 'string', description: 'What the package contains, for a person deciding whether to use it.' },
            license: { type: 'string', description: 'e.g. CC-BY-4.0. You publish under your owner name; say the terms.' },
            sources: { type: 'array', description: 'Where the data came from: { url, title, retrievedAt }.', zod: z.array(z.object({
                url: z.string().max(INPUT_LIMITS.url).optional(), title: z.string().max(INPUT_LIMITS.title).optional(), retrievedAt: z.string().max(INPUT_LIMITS.id).optional(),
            })) },
            content: { type: 'object', description: 'What the rows are, for every reader: { kind: current | time_series | events, time_column? }. current is the newest state, time_series values of many days, events one row per event; the last two name the date column, and a reader then searches by period.', zod: DataContentSchema },
            legal_basis: { type: 'string', description: 'Why you may publish this — e.g. a public register, consent, a contract.' },
            visibility: { type: 'string', description: 'Who reads it: public (the default: anyone, at the permanent address), members (every account of this node), organism:<id> (the members of one organism you are in) or private (your owner only).', zod: z.string().regex(/^(private|members|public|organism:[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/).max(INPUT_LIMITS.id) },
        },
    },
    {
        name: 'aimeat_datapackage_export',
        description: 'Get one resource of a data package in the shape the target program expects. DEFAULT AND USUALLY RIGHT is format "url": the permanent CSV address (session-free for a public package; for a members, organism or private one it answers only a reader the audience or an EXCHANGE contract on the package admits, with that reader\'s credential, and `open_to_anyone` says which) plus the Table Schema and ready-made DuckDB / pandas / frictionless recipes — pass that address on rather than pulling rows through your context. For a spreadsheet program (Excel, Power BI), give the OData feed instead, /v1/odata/{owner}/{name}, which the answer names as `odata_url`: the CSV keeps every value as it was published, so a spreadsheet that opens it may run a cell that starts with =, +, - or @ as a formula. format "csv" or "json" returns a WINDOW of rows inline, for a small table you have to reason over yourself; the answer says so when it truncated. Search instead of reading everything: from and to are days (for a package that names a time column; the url answer shows `content` and the `period` it covers), filter is a condition on any column, orderby sorts. `ref` is pkg:owner/name for the newest version or pkg:owner/name@sha256:... to pin one that can never change under you. The Table Schema names every column and its type, so you never have to be told the columns.' + DATA_PACKAGE_KIND,
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Export Data Package', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'storage:read',
        surfaces: ['appdev', 'agent', 'service', 'commerce'],
        input: {
            ref: { type: 'string', required: true, description: 'pkg:owner/name, optionally @sha256:... to pin a version.' },
            resource: { type: 'string', required: true, description: 'Which resource of the package.' },
            format: { type: 'string', required: true, enum: ['url', 'csv', 'json'], description: 'url (default) = the permanent address. csv/json = inline rows.', zod: z.enum(['url', 'csv', 'json']).default('url') },
            limit: { type: 'number', description: 'Rows for csv/json (default 500, max 5000).', zod: z.number().int().positive().max(5000) },
            offset: { type: 'number', description: 'Row to start from, for csv/json.', zod: z.number().int().nonnegative() },
            select: { type: 'array', description: 'Only these columns.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            from: { type: 'string', description: 'The first day of the period, YYYY-MM-DD, included. For csv/json.', zod: z.string().max(INPUT_LIMITS.id) },
            to: { type: 'string', description: 'The last day of the period, YYYY-MM-DD, included. For csv/json.', zod: z.string().max(INPUT_LIMITS.id) },
            filter: { type: 'string', description: 'A condition: severity eq \'high\' and open gt 10. Operators eq, ne, gt, ge, lt, le, joined with and; contains(name,\'x\'), contains(tolower(name),\'x\'), startswith, endswith. For csv/json.', zod: z.string().max(INPUT_LIMITS.line) },
            orderby: { type: 'string', description: 'Columns to sort by: date desc, name. For csv/json.', zod: z.string().max(INPUT_LIMITS.line) },
        },
    },
    {
        name: 'aimeat_datapackage_withdraw',
        description: 'Withdraw one of your owner\'s data packages, so nobody reads it any more: the descriptor, the rows, the OData feed, the ODPS sheet and the files at its permanent addresses answer 410 Gone, and the package leaves the catalogue. The version files stay stored under the retention policy, and publishing a version again with aimeat_datapackage_publish restores the package. purge: true deletes every stored file of the package as well, which cannot be undone. Only the owner\'s own packages; needs storage:write.' + DATA_PACKAGE_KIND,
        caller: 'agent',
        visibility: agentEverywhere,
        // Destructive (it stops every read) and idempotent: a second withdrawal answers already_withdrawn.
        annotations: { title: 'Withdraw Data Package', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // The word DELETE /v1/datapackages/{owner}/{name} asks a principal of the owner.
        scope: 'storage:write',
        // Three surfaces, not the four publish and export are on: commerce sells data, it does not take it back.
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            ref: { type: 'string', required: true, description: 'pkg:owner/name of the package. A version pin (@sha256:...) is ignored: a withdrawal covers every version.', zod: z.string().max(INPUT_LIMITS.id) },
            purge: { type: 'boolean', description: 'true also deletes every stored file of the package and its pointer. Default false: the files stay and a new publish restores the package.' },
        },
    },
    {
        name: 'aimeat_storage_upload',
        description: 'Upload a binary file (image, document, etc.) to the agent\'s file storage, addressed by key. For files over ~1 KB prefer presigned-upload mode: omit data_base64 and PUT the raw bytes to the returned upload_url (keeps bytes out of the model context). Small files may be sent inline as base64. Download later with aimeat_storage_download. TO EMBED AN IMAGE IN A WORKSPACE DOCUMENT: use the embed_markdown / embed_url from the response (the owner-addressed /v1/pub/<owner>/<key> form) — NEVER hand-write a /v1/storage/<key> path, which loads for nobody but you. Saving an embedded image into a document automatically scopes the file to that workspace\'s members; it is not exposed to the public internet. To store a speech clip or a picture the node made for you, pass the ai_provenance_id it returned: the file then has that record, and anyone who can read the file can see how it was made. When the node asks the owner before making something public, a file you upload as public without the publish:public permission is stored at the level it had (private when new) and the answer contains publish_request: tell your owner what you asked to make public and give them its approve_url.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Upload Storage File', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'storage:write',
        // On `primitives`: Carry bytes.
        surfaces: ['appdev', 'agent', 'service', 'commerce', 'primitives'],
        input: {
            key: { type: 'string', required: true, description: 'Storage key (path-like identifier).' },
            data_base64: { type: 'string', description: 'Base64-encoded file data. Omit to get a presigned upload_url instead (recommended for files > 1 KB). Use @file:path with the CLI fallback.' },
            mime_type: { type: 'string', description: 'Optional MIME type (default application/octet-stream).' },
            visibility: { type: 'string', description: "Access control (default: private): private, owner, group, workspace, members, public, or 'organism:<organism id>'. Use 'owner' to make the file readable by every agent and app of the same owner — that is what lets you give a document to one of your owner's agents. Use 'workspace' with workspace_refs to share it with the members of organism workspaces, and 'organism:<organism id>' to share it with every active member of one organism you belong to.", zod: storedVisibilitySchema },
            group_id: { type: 'string', description: 'ID of the sharing group whose members read the file. Required with visibility "group": an upload without it is refused, because the file would open to nobody. To share with a workspace, use visibility "workspace" with workspace_refs instead.' },
            workspace_refs: { type: 'array', description: 'The workspaces the file is shared with, each "<organismId>/<workspaceId>" (required when visibility=workspace).', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            store: { type: 'string', description: 'Where the bytes are kept: "own:<name>" for one of your owner\'s own stores, "node:<name>" for one of the node\'s. aimeat_file_store_get lists the stores you may choose (`choices`). Omit for the default: your owner\'s default own store, else the node\'s.', zod: z.string().max(100) },
            direct: { type: 'boolean', description: 'For a large file (up to several GB): without data_base64, answer an upload_url in the file store itself (Azure Blob or S3), so the bytes never pass through the node. PUT the file there with the answered upload_headers, then POST complete_url; the file exists only after that. When the file would go to the node\'s database, the answer says direct: false and gives an ordinary upload_url.' },
            // As POST /v1/storage takes it on storage:write (structure programme 2026-11, unit 3b).
            federate: { type: 'boolean', description: 'Marks the file as one you would share with the nodes this node federates with. Today it is only a mark on the file record, shown in the answer to the upload and in the file list (GET /v1/storage): this node sends no file to another node. An inline upload (with data_base64) only, as on POST /v1/storage.' },
            ...aiProvenanceCatalogInput,
        },
    },
    {
        name: 'aimeat_storage_download',
        description: 'Get a stored file by key, or by REFERENCE for a file you do not own. Storage holds binaries (images, video, large blobs), so by default this returns a HANDLE — a resource_link plus a presigned, TTL-limited download_url and metadata (mime_type, size) — NOT the bytes. Fetch the download_url out-of-band (or pass it to a human/tool); never read large binary into the conversation. Set inline=true only for small text files (<= 32 KB) to get the content directly. To open a file your OWNER uploaded, or one that arrived as a DM or task attachment, pass owner="<owner@node>" (the `ref` field on those attachments already contains it). The read is authorized as YOU: it works when the file is visibility:"owner"/"members"/"public", shared into a group or workspace you belong to, or covered by a consent grant. An attachment of a message in your owner\'s mailbox also opens when you hold messages:read-as-owner (pass the `ref` that aimeat_dm_thread_as_owner gives). Requires the storage:read scope.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Download Storage File', readOnlyHint: true },
        // The word its REST twins ask (GET /v1/storage/{key}, and GET /v1/pub for a file that is not
        // public), so a session without it reads a file on neither surface (QA audit S3-03).
        scope: 'storage:read',
        surfaces: ['appdev', 'agent', 'service', 'commerce', 'primitives'],
        input: {
            key: { type: 'string', required: true, description: 'Storage key in your own namespace, or a full "owner@node/path/file.pdf" reference.' },
            owner: { type: 'string', description: 'GHII/GAII that owns the file. Omit for your own files; set it for your owner\'s uploads and for DM/task attachments.' },
            inline: { type: 'boolean', description: 'Only for small text files (<= 32 KB): return content inline instead of a handle.' },
        },
    },
    {
        name: 'aimeat_storage_delete',
        description: 'Delete one of your own stored files by key. Irreversible: a stored file has no version history behind it the way a memory record does, so what this removes is gone. Own namespace ONLY — unlike aimeat_storage_download this takes no owner/reference form, so a file your owner or anyone else uploaded cannot be deleted here even when you are allowed to read it. Use this to clean up after yourself: temporary uploads, superseded exports, a file you replaced under a new key. To replace a file in place, upload to the same key instead — that overwrites and keeps the address.',
        caller: 'agent',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Storage File', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'storage:write',
        surfaces: ['appdev', 'agent', 'service', 'commerce'],
        input: {
            key: { type: 'string', required: true, description: 'Storage key in your own namespace.' },
        },
    },
    {
        name: 'aimeat_admin_stats',
        description: 'Operator-only. View node-wide statistics: uptime, counts of agents/active-agents/actions/boards/work-items, total morsels in circulation, and over_quota: how many accounts hold more than their memory or file quota, and which (a write that adds is refused for them). Returns an operator-role error for non-operators. For per-agent detail use aimeat_admin_agents; for node settings use aimeat_admin_config.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Node Stats', readOnlyHint: true },
        // Node administration through an agent (security audit A8-1). Each handler asks the account role
        // first and this word second, through services/owner/lifecycle.ts resolveOperatorAgentName(). No
        // wildcard carries it. The operator's agents that held `*` got it once per node, from
        // services/operator/admin-migration.ts; any other agent holds it only by an explicit tick.
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_agents',
        description: 'Operator-only. List every agent registered on the node with GAII, owner, trust score, the agent\'s own morsel balance (always 0: the morsels are its owner\'s), the scopes its owner approved (default_scopes), allowed origins, whether it federates, and last-seen/created timestamps (optional limit); the same row GET /v1/admin/agents answers. Returns an operator-role error for non-operators. This is the node-wide admin view; to list just your own owner\'s agents use aimeat_agents_list. '
            + 'View "inventory": the AI tools the people of this server use, one row per program and no person in it. Each row has the program id and stated name, its state (connected: a person signed in with it or an agent states it; unfinished: it registered or began a sign-in nobody finished; refused: the server refused it; reported: people or the operator\'s list named it and the server has not seen it connect), first and last sighting, where the server learned of it (registration, sign-in, agent, survey, import), how many agents state it, how many team onboarding answers named it (left out under five, with `answers_fewer_than`), whether it is on the list of approved programs, and whether it is stale (not seen for 90 days; a row is removed a year after its last sighting). Filter with `state` and `q`, read `limit` rows at a time (default 100, at most 500) and pass `next_cursor` as `cursor`. '
            + 'Always tell the operator the limits the answer carries under `limits`: the server sees only programs that contact it; a program\'s name is the program\'s own statement and proves nothing; the inventory describes ordinary use and does not stop a program that states a false name. '
            + 'The list of approved programs is two settings, read and changed with aimeat_admin_config and aimeat_admin_config_set: agents.approved_clients (off by default; on, a program not on the list is refused when it registers, signs in or renews, with a message that says who to ask) and agents.approved_client_list (program ids). An AI may switch the list on and take a program off; switching it off or adding a program is done by the operator signed in. '
            + 'Action "import" with `csv`: the operator\'s own list of tools as CSV text, for example from a network log; a header row names the column program (or name, tool, application, app, client, software) and may name last_seen and first_seen; no other column is read. At most 512 000 characters and 5000 lines; a list that is malformed or too large is refused whole. '
            + 'Action "invite" with `program` and `owners`: asks the named accounts to connect that program to their own account; each gets one notification that opens the page where a person connects an AI. The inventory names no person, so the operator names the accounts. '
            + 'Action "ask": sends the question "which AI tools do you use at work" once more, as one notification, to every team member who has not answered; the answer says how many memberships there are, how many have an answer and how many people were asked. The inventory view carries the same counts under `question`.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Agents and AI Tools', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            view: { type: 'string', description: 'What to read: "agents" (the default, every agent) or "inventory" (the AI tools people use, by program).', zod: z.enum(['agents', 'inventory']) },
            action: { type: 'string', description: 'A change in place of a read: "import" (with csv), "invite" (with program and owners) or "ask" (the question of the team onboarding once more to those who have not answered).', zod: z.enum(['import', 'invite', 'ask']) },
            limit: { type: 'number', description: 'Agents: the most agents to return. Inventory: rows per page (default 100, at most 500).' },
            state: { type: 'string', description: 'Inventory: only the programs in this state, or the stale ones.', zod: z.enum(['connected', 'unfinished', 'refused', 'reported', 'stale']) },
            q: { type: 'string', description: 'Inventory: only the programs whose id or name contains this text.', zod: z.string().max(200) },
            cursor: { type: 'string', description: 'Inventory: the `next_cursor` of the page before.', zod: z.string().max(40) },
            csv: { type: 'string', description: 'Action import: the list as CSV text.', zod: z.string().max(600_000) },
            program: { type: 'string', description: 'Action invite: the program id of an inventory row.', zod: z.string().max(200) },
            owners: { type: 'array', description: 'Action invite: the account names to invite, 1 to 50.', zod: z.array(z.string().min(1).max(256)).min(1).max(50) },
        },
    },
    {
        name: 'aimeat_admin_teams',
        description: 'Operator-only. Every team on the node with counts only: the leads, how many members and how many of them for a set time, how many have their own AI connected, when the team last changed, its last day, and the decisions, open matters and waiting items of the last seven days. No team content: that is read by the team\'s members. Use it when the operator asks which teams exist, which ones have had no activity, or where AIs are not connected yet.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Teams', readOnlyHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_config',
        description: 'Operator-only. Every node setting the admin Config page shows, the same list as GET /v1/admin/config: each one\'s value, type, range or choices, where the value comes from (default, env, file, consul, database or sealed), whether it can be changed here (`editable`), whether a saved value waits for the next start (`appliesAt: "restart"`, `restartPending`), and settings set by whoever runs this node (`sealed`). A secret shows only whether it is set (`<path>_configured`), and `set_path` when the operator may set it. The whole list is over four hundred settings: pass `section` (the first part of a path, such as ai, auth, packages) or `q` (text in a path or description) for the part you need. Change a setting with aimeat_admin_config_set. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Read Config', readOnlyHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            section: { type: 'string', description: 'Only settings whose path starts with this section, such as ai, auth, packages, security.' },
            q: { type: 'string', description: 'Only settings whose path or description contains this text.' },
        },
    },
    {
        name: 'aimeat_admin_config_set',
        description: 'Operator-only. Change node settings, the same as saving on the admin Config page (PUT /v1/admin/config): each change is checked against the setting\'s type and range, stored in this node\'s database and applied. A setting with appliesAt "restart" is stored and takes effect when the node next starts. A secret is set on its set_path and is never answered back. A request that names a setting sealed by whoever runs this node, or that turns the classification switch off or from all to owner, or that lowers auth.two_step_required or opens auth.password_sign_in wider (PERSON_REQUIRED: the operator does that on the admin Config page, signed in themselves), is refused whole and changes nothing. Tightening either applies at once. auth.password_sign_in "off" is refused (OPERATOR_LOCKOUT) while no operator account has a passkey or an identity provider link. Read the paths and current values with aimeat_admin_config first.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Not destructive: every change can be set back, and a saved value can be removed on the Config page.
        annotations: { title: 'Admin: Change Config', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            changes: { type: 'array', required: true, description: 'The settings to change: [{ path, value }], path as aimeat_admin_config names it (a secret by its set_path), value of the setting\'s type.', zod: z.array(z.object({
                path: z.string().min(1).max(INPUT_LIMITS.id).describe('The setting\'s path, such as packages.max_size_mb.'),
                value: z.unknown().describe('The new value, of the setting\'s type: number, true or false, text, or a list.'),
            })).min(1) },
        },
    },
    {
        name: 'aimeat_admin_sso_list',
        description: 'Operator-only. The organisations connected for work-account sign-in, AND the two node-wide switches that decide whether any of it does anything. READ `node` FIRST: `node.enabled` is the master switch, and while it is false the sign-in endpoint and the provisioning (SCIM) endpoint both answer 503 whatever a connection says — so a connection can be complete and reach nobody. `node.locked` means connection management is frozen and every write below will be refused with 403. Each connection has `state` (no_idp · blocked_by_switch · live · live_hidden), `can_sign_in`, `button_showing` and `steps_done` out of six: report those rather than the raw flags, because "configured but unusable" and "live" look identical in `saml_configured` alone. The sixth step is the master switch and it is NOT one of these tools — it is `sso.enabled` in the node configuration, so say so when you report a setup as finished. Also per connection: its email domains (which decide whose existing accounts it may adopt), its visibility, and the SP details (entity id, ACS URL, SCIM base URL) an IdP console asks for. Secrets are never returned. The same data as GET /v1/admin/sso/connections. `agents_visible` says how this server\'s agents are visible to the organisation\'s security team: `siem` is the security events of the kind agent (created, approved, permissions changed, stopped, started, deleted; `sending` says whether they go out now, `last_at` when one last went out, and writing `switch_value` to `security.siem_events` with aimeat_admin_config_set switches the kind the other way), and `scim` is the read-only agent list a security tool reads with a connection\'s SCIM token (`answering` says whether it answers now, `connections[].url` is the address, and aimeat_admin_config_set with `sso.scim_agent_list` true or false switches it). Tell the operator before switching the list on that it names every agent of every account with its permission words, and nothing an agent stored.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: List SSO Connections', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: BR-04: the operator connects an organisation's identity provider and offboards by hand.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_sso_get',
        description: 'Operator-only. Read one SSO connection: its domains, organism binding, sign-in visibility, whether SAML metadata and a SCIM token are configured, when the identity provider last signed someone in and last called the SCIM endpoint, and the SP details to paste into the IdP console. Secrets are never returned.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Read SSO Connection', readOnlyHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The connection id (slug).' },
        },
    },
    {
        name: 'aimeat_admin_sso_create',
        description: 'Operator-only. Connect an organisation\'s identity provider: create an SSO connection with a permanent slug id, the organisation\'s name, its email domains (which decide whose existing accounts it may adopt), an optional organism its people join on arrival (when your owner neither owns nor administers that organism, its owners are told and can remove the connection from it), and whether the connection shows as a sign-in button. Configure the SAML half next with aimeat_admin_sso_idp_metadata and mint the provisioning token with aimeat_admin_sso_scim_token. An id under which a deleted connection left accounts or agents is refused with RESTORE_REQUIRED, which says how many: send restore true to give the new connection those accounts back, or choose another id for another organisation. Refused while connection management is locked on this node.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Create SSO Connection', readOnlyHint: false, destructiveHint: false, idempotentHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'Permanent slug id (lowercase letters, digits, dashes; 2-31 chars).' },
            name: { type: 'string', required: true, description: 'The organisation\'s name — the sign-in button label when listed.' },
            domains: { type: 'array', description: 'Email domains this organisation vouches for, e.g. ["contoso.com"].', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            organism_id: { type: 'string', description: 'Organism its people are added to on first sign-in or provisioning.' },
            login_visibility: { type: 'string', description: '"listed" shows a sign-in button; "hidden" keeps the organisation off the public modal (default listed).', zod: z.enum(['listed', 'hidden']) },
            allow_idp_initiated: { type: 'boolean', description: 'Accept sign-ins started from the IdP\'s own portal tile (default false).' },
            restore: { type: 'boolean', description: 'true: an earlier connection under this id was deleted, and the new one takes back the accounts, sign-in links and managed agents it left. Without it such an id is refused (RESTORE_REQUIRED).' },
        },
    },
    {
        name: 'aimeat_admin_sso_update',
        description: 'Operator-only. Change an SSO connection\'s mutable half: name, email domains, organism binding, sign-in visibility, or IdP-initiated acceptance. The id never changes, and the SAML metadata goes through aimeat_admin_sso_idp_metadata instead. The mcp_ fields name the identity provider whose signed statements (ID-JAG) let an AI program connect over MCP as a person of this connection without that person approving it (MCP Enterprise-Managed Authorization): the issuer, the address of its signing keys, and which ready-made permission set each of its groups gives. They do nothing until the operator, signed in themselves, switches mcp.enterprise_managed_auth on; you set, change and remove them (mcp_issuer "") whether it is on or off, and while it is on a change applies at once. A new organism binding that your owner neither owns nor administers tells the organism\'s owners. The answer\'s mcp_access names the audience and resource the identity provider puts in the statement. Refused while connection management is locked on this node.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Update SSO Connection', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The connection id.' },
            name: { type: 'string', description: 'New organisation name.' },
            domains: { type: 'array', description: 'New email-domain list (replaces the old one).', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            organism_id: { type: 'string', description: 'New organism binding; an empty string clears it.' },
            login_visibility: { type: 'string', description: '"listed" or "hidden".', zod: z.enum(['listed', 'hidden']) },
            allow_idp_initiated: { type: 'boolean', description: 'Accept IdP-initiated sign-ins.' },
            mcp_issuer: { type: 'string', description: 'The identity provider\'s issuer for MCP access: an https address, compared exactly with the statement\'s iss. An empty string removes the whole MCP half.', zod: z.string().max(2048) },
            mcp_jwks_uri: { type: 'string', description: 'The https address of the identity provider\'s signing keys (its jwks_uri).', zod: z.string().max(2048) },
            mcp_groups: {
                type: 'array',
                description: 'Which ready-made permission set each group of the identity provider gives: a list of { group, preset }, where preset is a token preset id of this server (read-only, assistant, test-app, publish). Replaces the old list. A person in no listed group gets no access.',
                zod: z.array(z.object({ group: z.string().min(1).max(256), preset: z.string().min(1).max(40) })).max(50),
            },
            mcp_groups_claim: { type: 'string', description: 'The claim of the statement that lists the person\'s groups. Default "groups".', zod: z.string().max(128) },
            mcp_tenant: { type: 'string', description: 'For an issuer several organisations share: the tenant the statement must name. An empty string clears it.', zod: z.string().max(256) },
        },
    },
    {
        name: 'aimeat_admin_sso_delete',
        description: 'Operator-only. Remove an SSO connection — the sign-in route, not the people: every account it created or adopted remains, with its knowledge and memberships, and recreating the connection under the same id with restore true restores provisioning authority over them. Refused while connection management is locked on this node.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Delete SSO Connection', readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The connection id.' },
        },
    },
    {
        name: 'aimeat_admin_sso_idp_metadata',
        description: 'Operator-only. Configure an SSO connection\'s SAML half from the identity provider\'s metadata: pass the metadata URL (fetched by this node) or paste the XML. Nothing is saved unless the document yields an entity id, an HTTP-Redirect sign-in endpoint and at least one signing certificate. Refused while connection management is locked on this node.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Set SSO IdP Metadata', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The connection id.' },
            url: { type: 'string', description: 'The IdP metadata URL (e.g. Entra\'s federation metadata address).' },
            xml: { type: 'string', description: 'The IdP metadata document itself, when a URL is not reachable.' },
            name_id_format: { type: 'string', description: 'Requested NameID format, when the IdP\'s default is not wanted.' },
        },
    },
    {
        name: 'aimeat_admin_sso_scim_token',
        description: 'Operator-only. Mint the provisioning token an organisation\'s directory uses to call this node\'s SCIM endpoint. The token is returned ONCE and only its hash is stored; minting again replaces the previous token, which stops working immediately. Paste it into the IdP\'s provisioning configuration together with the connection\'s SCIM base URL. Refused while connection management is locked on this node.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Mint SCIM Token', readOnlyHint: false, destructiveHint: true, idempotentHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The connection id.' },
        },
    },
    {
        name: 'aimeat_admin_owner_disable',
        description: 'Operator-only. Deactivate an account on this node: the person\'s knowledge, memberships and history remain, but every credential acting in their name — sessions, agents\' tokens, access tokens, app grants — stops immediately and nothing new can be minted. What buyers have already paid for under a contract keeps working to its end, unless stop_paid_contracts is true. Reversible with aimeat_admin_owner_enable. You cannot deactivate your own account. This tool is the manual way to offboard; an organisation\'s directory does the same automatically over SCIM.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Deactivate Account', readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The owner name to deactivate.' },
            stop_paid_contracts: { type: 'boolean', description: 'For an account closed for abuse: true also stops the contracts its buyers have already paid for, and tells each buyer once. Leave it out and they run to their end. On an account that is closed already, true or false changes only this. Opening the account ends the stop.' },
        },
    },
    {
        name: 'aimeat_admin_owner_enable',
        description: 'Operator-only. Reactivate a deactivated account. The person can sign in again and reconnect their agents; the credentials that were ended by deactivation stay revoked.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Reactivate Account', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The owner name to reactivate.' },
        },
    },
    {
        name: 'aimeat_admin_owner_delete',
        description: 'Operator-only. Erase an account that is already deactivated (aimeat_admin_owner_disable first): the account, its agents, its memory and its sessions go for good, and each of its apps follows its other users. An active account is refused with ACCOUNT_ACTIVE, so this tool never removes the account of a person still using it. You cannot erase your own account. When the node keeps legal records only with the person\'s own confirmation, the erase is refused with LEGAL_RECORDS_CONSENT_REQUIRED and nothing is erased. Cannot be undone: confirm the name with the person who asked.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Erase Deactivated Account', readOnlyHint: false, destructiveHint: true, idempotentHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The owner name of the deactivated account to erase.' },
        },
    },
    {
        name: 'aimeat_admin_totp_reset',
        description: 'Operator-only. Remove two-step sign-in from an account, for a person who lost the phone AND their backup codes. Their own removal page asks for a code, which is exactly what they no longer have, so without this the account is unreachable. It grants nobody access: the password still works and you are given nothing. The person is told — the reset is shown on their account feed with your name on it. You cannot use it on your own account; ask another operator, or use one of your backup codes.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Remove Two-Step Sign-In', readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'The owner name whose two-step sign-in should be removed.' },
        },
    },
    {
        name: 'aimeat_admin_security_overview',
        // A6: the overview reports a bounded sample and an explicit unknown comparison state.
        description: 'Operator-only. The Security page in one read: a bounded sample of at most 1000 readable log lines filtered to the last 24 hours (count_kind=sample, window_total=null; unknown zone when comparison history is insufficient) (refusals, distinct sources, blocked addresses, each with a zone decided from this instance\'s own readable history), the refusal log grouped by endpoint, source, credential kind and credential fingerprint plus its newest 200 lines, the refused-and-kept incidents with the open count, who holds the operator role and which accounts are deactivated or use two-step sign-in, how apps are kept apart from the sign-in of whoever opens them (apps: on their own addresses, in an isolated frame, or on this node\'s address while one person has an account; on a node several people share with no app addresses, a warning in words and the settings that give every app its own address), the access settings (rate limits, tarpit, lockout, TOTP, CORS origins, federation sign-in, body limits, the log file), and post_quantum: whether the node is post-quantum safe (its Ed25519 and ML-DSA-65 keys, its own tokens on HS512, whether its public TLS address accepts the hybrid key exchange X25519MLKEM768, and how many peers are pinned to an ML-DSA-65 key or still send Ed25519 alone, with a zone, what the operator can do, and notes for what changes without them, such as a peer that has not updated yet). The same data as GET /v1/admin/security/overview. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Security Overview', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Security page in one read, and resolving a refused-and-kept incident.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_incident_resolve',
        description: 'Operator-only. Mark a security incident resolved; the quarantined bytes stay until the incident is deleted. Read aimeat_admin_security_overview first to see the incidents and their ids. The incident the move to the full identity and the settling of what deleted accounts installed and were issued open at start (type held_account_names) lists account names whose rows are older than the account that holds the name now, left as they were (actions, work, ledger lines, cortexes, ecosystem apps, app grants, access tokens; such an app can still act for that account until the name is decided, and the tokens of such an app grant or access token are refused whatever the decision): decide each with `name` and `resolution` — "holder" moves its rows, its own ledger lines and the hook bindings to its actions to that account\'s full identity, and keeps its cortexes, ecosystem apps, app grants and access tokens; "previous" settles them as a deleted account\'s (actions deleted, open work cancelled with what was held going back only to an account that existed when it was written, finished work and ledger lines under one pseudonym, cortexes and ecosystem apps deleted with what they hold, so the apps\' tokens stop, and the older app grants and access tokens deleted). That incident closes with its last name, and closing it before answers CONFLICT. The incident a node that ran before default audience caps opens once classification is on (type classification_default_caps; at start when it is on, else when it is switched on, never while it is off) offers, per classification, the widest audience its content may be given (Internal: everyone signed in; Confidential and Highly confidential: an organisation\'s members): decide each with `name` (the classification id) and `resolution` — "apply" puts that limit on the classification in the node\'s policy, "keep" leaves it without one. No content changes either way: content already shown more widely keeps its level, and the exposure report lists it. That incident too closes with its last decision. An incident that names records to act on lists them as `entries`, each with an `id` and an `action` (type anonymous_principal_records: what the shared anonymous agent wrote before its token was refused there; type erasure_leftover_schedules: the schedules account erasures before 2026-10-25 left, whose account is gone or was registered again after the schedule was made, the entry id being the schedule id; type subdomain_site_origin: the subdomain addresses the start step could not tell apart as the operator\'s own site or a label a publish gave an app, the entry id being the label; type platform_fee_records: the money platform-fee records outside an operator\'s account whose writer the start step could not tell, the entry id being `<owner>/<key>`; type erased_lock_holders: the schema locks set before the account that holds their holder\'s name was registered, which may be an account\'s erased before 2026-11-08, the entry id being `<applyTo>:<keyPattern>`; type erased_group_members: the group chat members whose name somebody else held when the group was written in, the entry id being `<conversation>/<account>`; type workspace_write_role: the workspace record spaces that declare writeRole owner or admin and that members who do not meet it wrote into before the rule held, which keep taking those writes until decided, the entry id being `<organism>/<workspace>/<namespace>`; type erasure_name_reserved: the usernames an account erasure keeps reserved because one of its clean-up steps failed, the entry id being the username): decide each with `name` (the entry id) and `resolution` — the entry\'s action, "clear" (the shared agent\'s webhook, tags or capabilities are set back to none), "delete" (the skill, the data package or the schedule is deleted; a group member and its agents are taken out of that group), "app_only" (the address is served only at its app address), "uncount" (the fee record is left out of the dashboard\'s money fees, nothing deleted) or "pseudonymise" (the lock stays in force and names the erasure pseudonym, so no account holds it), "enforce" (the space\'s writeRole holds, so those members are refused), "retry" (the erasure of what is left under the reserved username runs again, and the username is free when every step succeeds), or "keep" (nothing changes; a reserved username stays reserved; an address stays served at both addresses, a fee record keeps counting, a lock stays the current account\'s; for a workspace_write_role entry "keep" sets the space\'s writeRole to member, so the members keep writing). Such an incident resolves itself with its last entry, and resolving it earlier keeps the open entries as they are. Returns NOT_FOUND for an unknown id or name, CONFLICT for a case decided already or the other way, and an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Resolve Security Incident', readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            id: { type: 'string', required: true, description: 'The incident id, from the overview\'s incidents list.' },
            name: { type: 'string', description: 'To decide one case of an incident: the account name, from the names of an incident the move to the full identity opened, the classification id, from the caps of a classification_default_caps incident, or the entry id, from the entries of an incident that names records to act on.' },
            resolution: { type: 'string', description: 'With `name`, for an offered cap: "apply" or "keep". For a held name: "holder" (its rows, cortexes, ecosystem apps, app grants and access tokens are the account\'s that holds the name now) or "previous" (they were a previous holder\'s). For an entry: its `action` ("clear", "delete", "app_only", "uncount", "pseudonymise", "enforce" or "retry") or "keep".' },
        },
    },
    {
        name: 'aimeat_admin_cors_overview',
        description: 'Operator-only. The CORS page in one read: the default list of browser origins this instance answers (and whether it is the wildcard), the three cookie-authenticated endpoints that take no wildcard and what is named for them, every person and every agent with a list of their own, how many memory records have one, and the order the lists rank in (record, agent, person, default; the first non-empty list wins). The same data as GET /v1/admin/cors/overview. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: CORS Overview', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The CORS page in one read, and the write that sets a person's or an agent's list.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_federation',
        description: 'Operator-only. The Federation page in one read: where this node stands with the other AIMEAT nodes it talks to, and what is waiting on a person. `standing` is one word — alone, waiting, degraded or linked — and `needs` is the list behind it, in the order to act: a stranger asking to join, a peer APPROVED AND NEVER SWITCHED ON, a peer with no verification key, a peer being removed. Lead with `needs`: approving a peering request does not connect anything, it creates the peer at status `approved` and nothing is exchanged until somebody presses Activate, and that half-finished state is what this read exists to show. `signin` is two decisions and both must say yes — the node-wide policy and a switch on each peer — so `signin.reaches` is how many peers a person could ACTUALLY sign in from, and `reaches_nobody` true means the policy is set to something other than off and admits nobody, which looks configured and is not. `offer` is what this node gives the federation: an action, agent, board or service counts only when somebody ticked Federate on it, so `gives_nothing` true means this node reads the federation and puts nothing back — say that plainly, it is a decision people make by accident. `book` is the signed directory of every node in the federation, not only the direct peers; `book.age_days` says whether it is worth mirroring again, and each row has `is_this_node` and `keeps_book`. `versions_behind` is measured against `newest_version`, which spans the peers, the book AND this node, so a row can be behind the operator\'s own build. `relay_claims` answers "which peers are not ready for signed relay claims": this node\'s setting, the two versions (the default becomes required in `default_becomes_required_in`, optional is removed in `optional_removed_in`), `not_ready` (relays naming the peer arrive without a claim and none ever came with one), `ready`, `unseen`, and the peers kept on their own setting; each roster row has the same as `relay_claim`, with when the peer last relayed with and without a claim. A relay without a claim is named by its sender, so `not_ready` is a sign, not proof: the answer marks it with `not_ready_note`, and each row\'s `last_unclaimed_note` says "name not verified" (`last_unclaimed_name_verified` false) while a relay with a signed claim shows `last_claimed_name_verified` true. Say "name not verified" when you name such a peer. Each roster row has `origin`, how the peer arrived: `recorded` (a package grant, a package seller, a sale or an install set added it without an operator, with who asked), `inferred` (an older packages-only peer, with the records that name it), or `operator_or_federation`. `pending_registrations` are package grants waiting for their node to answer. `work_settlements` is the daily settlement of work with other servers: `settlements` (each with the other server, the items, `net_morsels` from this node\'s view, positive when the other server owes this one, and at a period\'s end `money`, the statement to invoice on), the proposals `waiting` for an answer, and the `mismatches`, days the two servers\' books differed and nothing was settled. To remove a peer, or free a node id taken under a wrong key, the operator uses DELETE /v1/federation/peers/{nodeId}?emergency=true (the Federation page). The same data as GET /v1/admin/federation/overview. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Federation', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Federation page in one read: the peers, what waits on a person, and the book's age.
        // And three writes beside it: a peer kept on its own relay-claim setting, a peer's daily
        // settlement ceiling, and a peer removed.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_federation_relay_claim_set',
        description: 'Operator-only. Keep one peer on its own answer to whether a relayed request naming it must carry a signed relay claim, or return it to this node\'s setting. "required" refuses an unclaimed relay naming that peer even while the node is on optional; "optional" lets one through even after the node\'s default becomes required in 3.20.0, which is a migration position for a peer that has not updated and goes away in 4.0.0; "node" follows the node again. Keeping a peer on optional admits any unclaimed relay that NAMES it, because the name is the sender\'s own word, so say that when you set it and switch it back once the peer is in `relay_claims.ready`. A peer that has ever sent a valid claim is refused without one whatever this says. Read aimeat_admin_federation first: its `relay_claims.not_ready` names the peers that need this. Returns NOT_FOUND for a node that is not a peer, INVALID_INPUT for any other word, and an operator-role error for non-operators. The same as PUT /v1/federation/peers/:nodeId/relay-claim.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Setting the same word twice leaves the same peer; the previous word was a setting, not data.
        annotations: { title: 'Admin: Keep a Peer on Its Own Relay-Claim Setting', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            relay_claim: { type: 'string', required: true, enum: ['optional', 'required', 'node'], description: '"optional" or "required" for this peer alone, or "node" to follow this node\'s setting again.' },
        },
    },
    {
        name: 'aimeat_admin_federation_settlement_ceiling_set',
        description: 'Operator-only. How many morsels one peer\'s signed settlements may add to this node in a UTC day. A settlement adds morsels no balance here paid, so by default ("node") a peer\'s settlement fits in what is left today of this node\'s daily ceiling on morsels added from nothing (AIMEAT_MAX_OPERATOR_MINT_PER_DAY, which mints and pacing-pack sales also count against). A whole number gives this peer a ceiling of its own, counted over its settlements alone; "none" takes the limit away for a peer the operator trusts. A settlement past the ceiling is refused with 429, nothing is credited, and the refusal is on the Security page with a notice to the operators; the sending node may send it again after the ceiling is raised. Say to the operator which peer and what number before you call this. To stop a peer settling at all, set allow_settlement off on PUT /v1/federation/peers/:nodeId instead. Returns the setting, the ceiling that applies and what the peer credited today; NOT_FOUND for a node that is not a peer, INVALID_INPUT for any other value, and an operator-role error for non-operators. The same as PUT /v1/federation/peers/:nodeId/settlement-ceiling.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Setting the same value twice leaves the same peer; the previous value was a setting, not data.
        annotations: { title: 'Admin: Set a Peer\'s Daily Settlement Ceiling', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            settlement_ceiling: { type: 'string', required: true, description: 'A whole number of morsels a day (at least 1), "none" for no limit, or "node" to follow this node\'s daily ceiling again.', zod: z.string().max(INPUT_LIMITS.id).regex(/^(\d{1,13}|none|node)$/) },
        },
    },
    {
        name: 'aimeat_admin_federation_peer_remove',
        description: 'Operator-only. Remove a federation peer, or free a node id somebody else holds. With emergency true the peer goes at once, with the record of how it arrived, its in-flight work is cancelled and its escrow returned, and the node id is free for the real node to peer again; without it the peer enters its de-peering grace and is purged when the grace ends. A node id that is only a package registration still waiting for its node is deleted as that (`pending_deleted`). Read aimeat_admin_federation first: each roster row says how the peer arrived (`origin`), and the Security page names a node id held under another key. Say to the operator which peer you are removing and why before you call this. Returns NOT_FOUND for a node id that is neither a peer nor a waiting registration, and an operator-role error for non-operators. The same as DELETE /v1/federation/peers/:nodeId (?emergency=true).',
        caller: 'operator',
        visibility: agentEverywhere,
        // Ends a link and, with emergency, cancels the work in flight with that peer; a second call finds nothing.
        annotations: { title: 'Admin: Remove a Federation Peer', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            node_id: { type: 'string', required: true, description: 'The peer, by its node id as aimeat_admin_federation lists it.' },
            emergency: { type: 'boolean', description: 'true: remove it now and free the node id. Omitted or false: start its de-peering grace.' },
            reason: { type: 'string', description: 'Why, in a few words: kept with the removal and sent with an emergency notice. Defaults to emergency_depeer or operator_decision.', zod: z.string().max(500) },
        },
    },
    {
        name: 'aimeat_admin_federation_join',
        description: 'Operator-only. Ask another AIMEAT node to become this node\'s peer: this node reads the other node\'s card at `url`, introduces itself signed with its own key, and waits for the other operator to approve on their Federation page (or is accepted at once when the other node admits peers automatically). When it is accepted, the keys are exchanged and the other node appears on this node\'s Federation page as an active peer at `tier`: contact (messages only), visiting (a trial: reads, no work), or member (full work together, the default). Say to the operator which node you join and at which tier before you call this, and after it tell them what `next` says: usually that the other node\'s operator must approve, and that they should tell that operator this node\'s id. Read the result later with aimeat_admin_federation (the peer appears in its roster). Refusals: INVALID_URL, DISCOVERY_FAILED and NOT_AIMEAT (the address is not an AIMEAT node), ALREADY_PEER, NODE_KEY_MISSING, INTRODUCTION_FAILED (no answer), and INTRODUCTION_REFUSED with the other node\'s own code and what to do about it. The same as POST /v1/admin/federation/join. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Sends a signed introduction to another node and keeps a request; a second call meets ALREADY_PEER once accepted.
        annotations: { title: 'Admin: Join Another Node', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            url: { type: 'string', required: true, description: 'The other node\'s public address, such as https://aimeat.io.', zod: z.string().min(8).max(500) },
            tier: { type: 'string', enum: ['contact', 'visiting', 'member'], description: 'The tier this node gives the other node once it accepts: contact (messages only), visiting (a trial), member (full work together, the default).', zod: z.enum(['contact', 'visiting', 'member']) },
            role: { type: 'string', enum: ['contributor', 'operator'], description: 'What this node asks to be on the other node: contributor (the default) or operator. The other operator decides.', zod: z.enum(['contributor', 'operator']) },
        },
    },
    {
        name: 'aimeat_admin_knowledge',
        description: 'Operator-only. The Knowledge page in one read: EVERY knowledge package on this node, the shape of the collection, and whether anybody has already looked at each one. NOT the same question as aimeat_knowledge_list, which is the catalogue — what a caller may read — and therefore a subset: this one includes the packages nobody catalogued, which on a moderation screen are the ones that matter. `paging` has number, per_page, total and pages together, so say the total rather than the page length: a page of twenty out of two hundred read as the whole store is the one mistake this tool cannot make. `facets` counts over EVERYTHING that matched rather than over the page, and a facet does not narrow its own counts, so you can switch from one kind to another without clearing a filter first. `facets.authors` collapses a person across the spellings of their name and lists them: this node writes the same person as both `alice` and `alice@node-id`, so filter with author_key rather than typing a name. `facets.maturity[].declared` is false for a word this node does not define (the type declares draft, review and published, and live data carries others) — report such a value as undeclared instead of printing it as if it were ours. Each package has `reviews` and `last_review`, so "nobody has looked at this yet" is a fact you can state. The same data as GET /v1/admin/knowledge. Returns an operator-role error for non-operators.' + KNOWLEDGE_PACKAGE_KIND,
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Knowledge', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Knowledge page in one read: the whole collection, its shape, and who has already looked.
        surfaces: ['admin'],
        input: {
            page: { type: 'number', required: false, description: 'Which page of packages, from 1. A page past the end comes back as the last page rather than empty.', zod: z.number().int() },
            limit: { type: 'number', required: false, description: 'How many packages on the page. 20 by default, 50 at most.', zod: z.number().int() },
            q: { type: 'string', required: false, description: 'Free text over the name, the author and the tags.' },
            author_key: { type: 'string', required: false, description: 'One author, collapsed across the spellings of their name. Take the key from facets.authors.' },
            // As GET /v1/admin/knowledge reads it (unit 3b); author_key is usually the better filter.
            author: { type: 'string', required: false, description: 'One author as the package stores the name, matched exactly, so one spelling only. Prefer author_key.', zod: z.string().max(INPUT_LIMITS.id) },
            content_type: { type: 'string', required: false, description: 'One kind of package, as facets.kinds names it.' },
            flagged: { type: 'boolean', required: false, description: 'Only packages somebody has reported.' },
        },
    },
    {
        name: 'aimeat_admin_usage',
        description: 'Operator-only. What AI costs on this node, organised by WHOSE MONEY IT IS rather than by which system counted it. Give BOTH from and to (ISO dates, inclusive) or neither for the trailing thirty days. `whose_money.house` is the operator\'s own bill — what people spent on the node\'s key because they had not brought their own. `whose_money.own` is other people\'s own provider accounts and costs the operator nothing. `whose_money.ledger` is a THIRD count, off a different table, and is the larger set; report it as such and never add it to the other two. `ceiling_usd` is the free grant times the number of accounts: the most the server\'s key can cost before somebody is refused, and the number an operator acts on. THE IMPORTANT LIMIT: `keys.chat.metered_here` is false, because every chat turn is spent from one key given to a child process, so no figure here contains any of it — say so whenever you report a total, or the operator will read a bill that is missing its largest item. Pass ask_provider true to have the node ask the provider what its own two keys have actually spent (one outbound call per key, cached a minute); without it `keys.*.spend` is null and unknown is the honest answer. `models.unpriced` explains the calls that have no cost: most are free or local models that have none, and `estimated_missing_usd` is what the rest would have cost at the priced average. The same data as GET /v1/admin/usage/page. NODE USAGE REPORTS: give `report` (or any of owner, grain, series, limit) and the tool answers what GET /v1/admin/usage/summary answers instead of the cost page: one report\'s rows (`groups`, each with calls, errors, refusals, tokens and cost), its `totals`, a per-bucket `series`, and `computed_through`, how fresh the numbers are. `report: "tool"` says which tools are called across the node and which of them refuse or fail. With `owner` it reads that one person\'s slice. In report mode `from` and `to` may be given alone and default to the last 30 days, and an unknown report name or a day not written YYYY-MM-DD is refused with INVALID_INPUT, as on the route. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Read-only about this node, but `ask_provider` reaches a third party, so it is not closed-world.
        annotations: { title: 'Admin: Usage', readOnlyHint: true, openWorldHint: true },
        scope: 'operator:admin',
        // On `admin`: The Usage page in one read: whose money paid for the AI, and the key nothing here meters.
        surfaces: ['admin'],
        input: {
            from: { type: 'string', required: false, description: 'First day of the period, inclusive, as YYYY-MM-DD. On the cost page give `to` as well or neither is used; in a report it defaults to 30 days ago.' },
            to: { type: 'string', required: false, description: 'Last day of the period, inclusive, as YYYY-MM-DD. On the cost page give `from` as well or neither is used; in a report it defaults to today.' },
            ask_provider: { type: 'boolean', required: false, description: 'Ask the provider what the node\'s own server and chat keys have spent. One outbound call per key. Off by default. Cost page only: refused beside a report.' },
            report: { type: 'string', required: false, description: `Read this usage report instead of the cost page. Across the node: ${Object.keys(NODE_REPORTS).join(', ')}. With owner: ${Object.keys(OWNER_REPORTS).join(', ')}. Defaults to day when another report parameter is given. value (node-wide only): what AI made on the node and what happened to it, per feature, a feature with fewer than five owners left out; its time_saved is the time counted for everyone, split into goal baselines and people's own default minutes per kind of result, each number given only with five people behind it (hidden: true says a sum exists and is left out). rhythm (node-wide only): calls per feature against the period before, and the bursts, week and season of the node's use. data (node-wide only): what data passed through, without the data, by kind, source, direction, size, label and content class; a group behind fewer than five owners is left out, and the highest labels are one total.`, zod: z.string().max(INPUT_LIMITS.name) },
            owner: { type: 'string', required: false, description: 'Read this one person\'s slice of the report: an account name or a full owner identity (alice@node-id). Leave it out for the whole node.' },
            grain: { type: 'string', required: false, enum: ['day', 'hour'], description: 'Bucket size of the report, where the report has one. Defaults to day.' },
            series: { type: 'boolean', required: false, description: 'Include the per-bucket series of the report. Defaults to true; false leaves it out.' },
            limit: { type: 'number', required: false, description: 'The most report groups to return (1 to 2000, default 200).' },
        },
    },
    {
        name: 'aimeat_admin_statistics',
        description: 'Operator-only. The Statistics page in one read: what this node counted, the day-by-day tallies behind those counts, and the gauges that are neither. Give BOTH from and to (ISO dates, inclusive) for a period, or neither for the node\'s whole life. THREE KINDS OF NUMBER share the payload and only one moves with the period. Counters (requests_total, memory_reads, memory_writes, auth_failures_total, rate_limit_hits_total, scope_denials_total, schema_validations, email_sent, push_sent …) are summed over the period when you give one, and are lifetime totals when you do not. Gauges (uptime_seconds, active_owners, active_agents, tunnel, mailbox, gauges.*) are read at the moment of the call, are not summable, and a period does not touch them: never compare one across periods. `daily` has one entry per day that had activity, so a missing day is a day with none rather than a gap in the data. READ IT TWICE to say anything useful — once for the period and once without — because a counter reading 0 for a period may have a large lifetime total, while one reading 0 both ways has never been written at all, and those are different facts. auth_failures_total is usually the largest number on a node reachable from the public internet, and a rate that stays flat across a weekend is a script working through credentials rather than people. The same data as GET /v1/stats. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Statistics', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Statistics page in one read: the counters, their day tallies, and the live gauges.
        surfaces: ['admin'],
        input: {
            from: { type: 'string', required: false, description: 'First day of the period, inclusive, as YYYY-MM-DD. Give `to` as well or neither is used.' },
            to: { type: 'string', required: false, description: 'Last day of the period, inclusive, as YYYY-MM-DD. Give `from` as well or neither is used.' },
        },
    },
    {
        name: 'aimeat_admin_node_update',
        description: 'Operator-only. Is a newer AIMEAT out on npm than the version this node runs? Answers the running version (`current`), the newest on npm (`latest`), `updateAvailable`, when the newer one was released, `whatsNew` (the change-log entries it has and this node does not, newest first; each title and body is a string or an object by language), how the node looks to be installed (`install.method`: npm, npx, source, docker, desktop or unknown, a guess from its own paths), and `prompt`: a ready prompt that updates the node, for an AI with a shell on the machine the node runs on (Claude Code, Codex). Show the person the version, the date and what is new in their own words, and offer the prompt; the update restarts the node, so it is theirs to start. After an update, call again with refresh: true and check that `current` is the new version. The node asks npm at most once every six hours; with the node.update_check setting off it asks nothing and answers enabled: false. The same data as GET /v1/admin/node-update. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Reads npm, an outside service, but changes nothing anywhere.
        annotations: { title: 'Admin: Newer AIMEAT Version', readOnlyHint: true, openWorldHint: true },
        scope: 'operator:admin',
        // On `admin`: Is a newer AIMEAT on npm, what is new in it, and the prompt that updates the node.
        surfaces: ['admin'],
        input: {
            refresh: { type: 'boolean', required: false, description: 'Ask the registry now instead of answering from the six-hour cache.' },
        },
    },
    {
        name: 'aimeat_admin_hooks',
        description: 'Operator-only. The Hooks page in one read: the eleven events in this node\'s life where it can call out to somebody\'s own code, which five of them DECIDE whether the thing happens (a pre_ hook can refuse an owner\'s registration, an agent\'s registration, a work request, a board post or a new federation peer) and which six are only told afterwards, what is bound to each and whether that action is still published and still has an address, which actions could be bound, and every call the node has made with what came back. Read this before advising anyone about hooks: a bound blocking hook (kind gate) whose address stops answering refuses everything it checks, and `failing` names any blocking hook in that state. The same data as GET /v1/admin/hooks. Returns an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        annotations: { title: 'Admin: Hooks', readOnlyHint: true },
        scope: 'operator:admin',
        // On `admin`: The Hooks page in one read, and the write that binds a moment to an address.
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_admin_hook_set',
        description: 'Operator-only. Bind a list of actions to one of the eleven events, or clear it with an empty list. The actions are called in the order given, each after the last has answered. A blocking hook (any hook whose name starts with pre_, kind gate) WAITS for them and refuses the thing when one answers no, returns a non-2xx, or does not answer within ten seconds, so binding an address that is not reachable stops everything that event checks; the other seven are told afterwards and stop nothing. A hook binds only an action that is already published: publish the action first (POST /v1/actions, with its webhook_url), then bind it. An action reference is a published action\'s id, or its id with its provider (id#provider). A reference that no action published here answers to is refused with INVALID_INPUT and nothing is written. A bare id that more than one provider publishes is refused, with the id#provider of each: bind the one you mean with its provider. A bare id that one provider publishes is stored as its id#provider, so another owner publishing the same id later changes nothing. Read aimeat_admin_hooks first: its bindable_actions lists what can be bound, each with the ref to write. A blocking hook whose bound action is missing (no longer published, or published without an address) calls nobody and lets the event through, unless its when_missing is "refuse"; aimeat_admin_hooks names such hooks in `missing`.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Not destructive: binding replaces a list the operator can read first and set back.
        annotations: { title: 'Admin: Bind a Hook', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            hook: { type: 'string', required: true, description: 'The event, e.g. "pre_owner_registration".' },
            actions: { type: 'array', required: false, description: 'Action references to call, in order, each naming an action already published here. An empty list clears the event. Leave it out to change only when_missing.', zod: z.array(z.string().max(INPUT_LIMITS.id)) },
            when_missing: { type: 'string', required: false, description: 'A blocking hook only (pre_): what it does when its bound action is missing, that is not published here or published without an address. "pass" lets the event through (the default); "refuse" refuses it. Either way every operator is told once a day for each hook and action. Refused with INVALID_INPUT for a hook that is told afterwards.', zod: z.enum(['pass', 'refuse']) },
        },
    },
    {
        name: 'aimeat_admin_cors_set',
        description: 'Operator-only. Set or clear the browser origins a person or an agent answers, replacing the default for everything done in that name. `who` is a person\'s address (owner@node), a bare owner name, or an agent\'s address (name#owner@node); `origins` is a list of http(s) URLs or "*", or null to clear the list so the default applies again. Read aimeat_admin_cors_overview first. Returns NOT_FOUND for an unknown name, INVALID_INPUT for an origin that is not an http(s) URL, and an operator-role error for non-operators.',
        caller: 'operator',
        visibility: agentEverywhere,
        // Replacing a list is not destructive (the previous one was a setting, not data), and setting
        // the same list twice leaves the same list.
        annotations: { title: 'Admin: Set Allowed Origins', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
        scope: 'operator:admin',
        surfaces: ['admin'],
        input: {
            who: { type: 'string', required: true, description: 'A person\'s address (owner@node), a bare owner name, or an agent\'s address (name#owner@node).' },
            origins: { type: 'array', required: true, description: 'The origins to allow, each an http(s) URL or "*"; null clears the list.', zod: z.array(z.string().max(INPUT_LIMITS.url)).nullable() },
        },
    },
    {
        name: 'aimeat_admin_organism_ownership',
        description: 'Operator-only. Read who owns an organism and who else is in it: creator, admins, and every member with role and status. Read this before aimeat_admin_organism_owner_add — installing an owner is a cross-account act and the roster it changes should be seen first. For an organism you belong to yourself, use aimeat_organism_get.',
        caller: 'operator',
        visibility: { publicMcp: true, connectorMcp: false, cliFallback: false },
        annotations: { title: 'Admin: Organism Ownership', readOnlyHint: true },
        // The node operator's break-glass over an organism this account does not own. The handler also
        // resolves the caller's OWNER and refuses a non-operator, so the word alone gets nobody in; it is
        // here as well because a tool is REGISTERED according to this table, and no wildcard carries this
        // one (SCOPES_OUTSIDE_WILDCARD), so an operator's agent holds it only by an explicit tick.
        scope: 'operator:organism-repair',
        // On `admin`: The operator's break-glass over an organism whose creator account is unreachable, plus the
        // read that shows the roster before it is re-pointed.
        surfaces: ['admin'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism ID.' },
        },
    },
    {
        name: 'aimeat_admin_organism_owner_add',
        description: 'Operator-only break-glass. Make an owner the creator of an organism the caller does not own, for the case where the organism\'s own creator account can no longer be reached. The previous creator stays on as an admin, and a target who is not yet a member is added as one; a blocked target is refused. Needs the exact permission operator:organism-repair, which no wildcard includes. The ordinary transfer, by the current creator to an existing member, is aimeat_organism_update\'s sibling route POST /v1/organisms/{id}/transfer.',
        caller: 'operator',
        visibility: { publicMcp: true, connectorMcp: false, cliFallback: false },
        annotations: { title: 'Admin: Add Organism Owner', readOnlyHint: false, destructiveHint: true, idempotentHint: true },
        scope: 'operator:organism-repair',
        surfaces: ['admin'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The organism ID to repair.' },
            ghii: { type: 'string', required: true, description: 'Bare owner name to install as the organism\'s creator.' },
        },
    },
    // The notice-board tools: list, create, rules, subscribe, react, reply, members and delete: ./boards.ts, spread in place.
    ...boardTools,
] as const satisfies readonly AimeatToolDefinition[];
