/**
 * @file capabilities-groups-skills.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Capabilities, catalogue directories, consent, flags, sharing groups, chat instances, knowledge packages and skills registry tool definitions.
 *   One slice of CLI_FALLBACK_TOOL_DEFINITIONS; re-assembled in order by definitions.ts.
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-29 — aimeat_appdev_pitfall_report takes way_out { kind, ref }; aimeat_appdev_pitfall_list takes
 *     enforced and says what it names apart under enforced and covered.
 *   2026-12-28 — aimeat_flag_report says by which name an extension or a cortex is reported (security review portion 85, H-2).
 *   2026-12-27 — aimeat_consent_list and aimeat_access_list name `holder`, who gave each consent (security
 *     review portion 73, 73-5).
 *   2026-12-26 — aimeat_skill_update says what a change does to the kept older versions (security review
 *     portion 62).
 *   2026-12-25 — aimeat_skill_list drops scopeEnforcedFrom: memory:read applies.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   2026-12-24 — aimeat_capabilities_update and _delete name whose capabilities an agent manages: every one of
 *     its owner's account.
 *   2026-12-24 — aimeat_appdev_overview names similar_apps, which it answers with needs (services/app/similar.ts).
 *   2026-12-22 — aimeat_capabilities_invoke says that an extension action has no dry run, and
 *     aimeat_capabilities_create names the ids the node keeps for its own entries (security review portion 33).
 *   2026-12-25 — aimeat_appdev_overview's `needs` answers part_matches: components, Design Book, Cultivar and
 *     libraries in one list (services/appdev/internal/part-need.ts).
 *   2026-12-19 — aimeat_appdev_overview takes `needs` (what the app must do) and answers library_matches
 *     (services/appdev/library-need.ts).
 *   2026-12-16 — aimeat_capabilities_create and _update take visibility network and tag:<tag> (federation phase C.2).
 *   2026-12-14 — aimeat_consent_grant says a "*" consent is held to the label cap of each record it opens
 *     (LABEL_CAPS_AUDIENCE, nothing stored) and that the owner's audience exception lets one through.
 *   2026-12-16 — aimeat_capabilities_invoke says what `node` does: the call runs for the member account there, paced from home (federation phase A).
 *   2026-12-13 — aimeat_capabilities_invoke runs an AI function on another node (aifn:<owner>@<node>/<name>) through the node the caller attached.
 *   2026-12-12 — aimeat_capabilities_invoke takes dry_run, compare_version and check_output (AI functions phase 2).
 *   2026-12-12 — aimeat_capabilities_create, _update and _invoke describe AI functions; _invoke takes `version` (AI functions phase 1).
 *   2026-12-10 — aimeat_secret_set says a secret stored with a host can serve everyone who calls the owner's extension (shared_vault_secrets).
 *   2026-12-04 — aimeat_skill_publish, aimeat_skill_update and aimeat_skill_delete ask skills:write (memory:write
 *     still covers it); link and unlink stay memory:write.
 *   2026-11-27 — aimeat_app_template_propose takes `recipe` (models/template-recipe.ts TemplateRecipeSchema)
 *     (wish-omistaja-tekee-omia-sovelluspohjia-ja-aloittaa-seuraavan-app).
 *   2026-11-25 — The knowledge package tools moved to ./knowledge.ts (max-file-lines), spread in place;
 *     aimeat_knowledge_create joins them there.
 *   2026-11-21 — aimeat_appdev_pitfall_report's category says a word outside the list files under the
 *     nearest category with a warning, instead of being refused.
 *   2026-11-21 — aimeat_skill_publish's visibility names the public default of a new skill bound to an app.
 *   2026-11-21 — aimeat_appdev_pitfall_report takes evidence, seen_version, tags, supersedes,
 *     confirm_new, kind and retired_by, and its description and category name the fixed list and the
 *     SIMILAR_ENTRY refusal; aimeat_appdev_overview and aimeat_appdev_pitfall_list take `areas`.
 *   2026-11-20 — aimeat_appdev_pitfall_report's `app_ref` example names the app without `.html`.
 *   2026-11-19 — aimeat_appdev_overview names the Atelier shells and genres instead of the T1/T2/T3
 *     shells; aimeat_app_template_propose no longer asks for a tier (optional and deprecated).
 *   2026-11-13 — aimeat_group_list and aimeat_group_get say which groups an agent sees with and without
 *     consent:groups (developer ruling 2026-11-13; structure programme 2026-11, unit 7).
 *   2026-11-13 — aimeat_knowledge_links takes relation (unit 3b).
 *   2026-11-21 — aimeat_skill_publish names skill.toolFieldIssues for a skill bound to an app.
 *   2026-11-21 — aimeat_skill_publish names skill.ownerScopeIssues for a skill bound to an app.
 *   2026-11-13 — aimeat_group_create takes default_permissions (unit 3b).
 *   2026-11-14 — aimeat_consent_list says whose consents it lists: the agent's own, or the account's with
 *     consent:read-as-owner.
 *   2026-11-13 — aimeat_consent_list takes recipient (unit 3b).
 *   2026-11-13 — aimeat_instance_list takes platform (unit 3b).
 *   2026-11-13 — aimeat_catalogue_directory takes country and interests (unit 3b).
 *   2026-11-13 — aimeat_capabilities_update takes callable, inputSchema, outputSchema,
 *     deprecationMessage, replacedBy and the record fields, as PUT /v1/capabilities/:id does (unit 3b).
 *   2026-11-13 — aimeat_capabilities_create takes whenNotToUse and the record fields of
 *     ./capability-record-input.ts, as POST /v1/capabilities does (structure programme 2026-11, unit 3b).
 *   (2026-11-08) aimeat_appdev_pitfall_list names each row's `open` call instead of a rule to pick one.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-11-08 — aimeat_consent_grant takes `role` (read | write), the field POST /v1/consent reads, so
 *     the role reaches the AI too; write keeps the route's rules and names aimeat_workspace_member_grant.
 *   2026-11-01 — aimeat_consent_grant takes a party recipient with pinned_version, allow_url_key and
 *     terms_required: a named share of a data package (plan doc-mvwxcas3dom3, D3.4).
 *   2026-10-29 — The two operator propose-then-confirm tools moved unchanged to ./operator-config.ts (max-file-lines).
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-26 — aimeat_capabilities_get says who is shown a private or not yet published capability (secaudit2026oct22).
 *   2026-10-25 — aimeat_share_list declares memory:read, the word its REST twins ask (secaudit2026oct22, aimeat_share_list:missing-memory-read).
 *   2026-10-20 — aimeat_knowledge_list, aimeat_knowledge_get and aimeat_knowledge_links declare memory:read, as aimeat_memory_read does (secaudit 2026-10, v56).
 *   2026-10-18 — aimeat_operator_agent_configure takes `clearance`, lowering only (plan doc-mvdipuyqraas, L2.3).
 *   2026-10-26 — Agent Skills standard: aimeat_skill_publish takes any file of the skill folder,
 *     a binary file as { content, encoding: "base64" }, and keep_files, and says a new skill must
 *     follow the standard (NOT_STANDARD); aimeat_skill_get takes body_only and path.
 *   2026-11-12 — aimeat_skill_delete: the tool for DELETE /v1/skills/:name, which no AI could call
 *     (wish-the-owner-s-ai-can-remove-an-agent-end-its-task-and-delete-a).
 *   2026-10-18 — aimeat_skill_publish and aimeat_skill_update say they answer publish_request when the node asks the owner (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-17 — aimeat_skill_publish and aimeat_skill_update take visibility `organism:<id>` (plan doc-mvcn6c7e4e5q, V3.9).
 *   2026-10-17 — aimeat_skill_publish's description: a SKILL.md description with a colon is folded or quoted, or BAD_YAML (pitfall-list round).
 *   2026-10-16 — aimeat_capabilities_vouch declares capability:write; the operator tools' descriptions say
 *     what the connector's routes now admit (QA audit D2-02).
 *   2026-10-12 — aimeat_skill_list names memory:read, the word GET /v1/skills asks; enforced from 4.0.0.
 *   2026-10-20 — aimeat_consent_grant says whose data the consent covers (the caller's own), and what
 *     recipient "*" meets on a node whose publish gate is on (secaudit 2026-10).
 *   2026-10-12 — aimeat_consent_grant: `scope` is the reach local, federation or auth (private and dmz
 *     kept as older names for local) and optional, the node picking the default (Core 2026-11 AUTHZ-18).
 *   2026-10-09 — aimeat_secret_set takes an optional `host`; aimeat_secret_list names the host binding
 *     and who made it (secrets audit 2026-10-09, item 10).
 *   2026-10-08 — aimeat_skill_publish takes ai_provenance and ai_provenance_id: SKILL.md is prose a
 *     reader loads and a skill can be public, so how it was written is recorded (aiprov E12).
 *   2026-10-05 — The group is declared `as const satisfies`, its exact field schemas are here, and each
 *     definition carries its annotations, scope and surfaces (secaudit 2026-10, M3).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   2026-09-19 — The two template tools name a genre, not the Classic shell, as their example of
 *     what the node ships.
 *   v1.4.1 — 2026-09-13 — aimeat_appdev_overview says its model orders learned pitfalls and hides
 *     none; aimeat_appdev_pitfall_list names the doors that open one entry instead of
 *     aimeat_knowledge_get, which cannot find this package from most agents.
 *   v1.4.0 — 2026-09-06 — The owner's secrets vault: aimeat_secret_list / _set / _delete.
 *   v1.3.0 — 2026-09-03 — aimeat_skill_update: visibility without a republish (the PATCH door).
 *   2026-07-19 — AppDev pitfall KB (Phase 4): reserved-package guard + optional model tag on contribute; register pitfall tools
 *   v1.2.0 — 2026-08-11 — Remove aimeat_feedback_send/inbox. Reaching the operators is now an
 *     ordinary message to support@operators via aimeat_dm_send, answered in Messages.
 *   v1.0.0 — 2026-07-13 — Extracted from definitions.ts (pure extraction; no behavior change).
 */

import { FLAG_REASONS, FLAG_TARGET_TYPES, OVERVIEW_SECTIONS } from '../../models/tool-input-vocabulary.js';
import { CONSENT_REACHES } from '../../utils/consent-reach.js';
import { INPUT_LIMITS, documentText } from '../../models/input-limits.js';
import { z } from 'zod';
import type { AimeatToolDefinition } from './types.js';
import { agentEverywhere } from './types.js';
import { AI_PROVENANCE_TOOL_NOTE, aiProvenanceCatalogInput } from './ai-provenance-note.js';
import { organismAudienceInput } from '../input-schemas.js';
import { CAPABILITY_RECORD_INPUT } from './capability-record-input.js';
import { knowledgeTools } from './knowledge.js';
import { TemplateRecipeSchema } from '../../models/template-recipe.js';

/** A capability's visibility on the agent tools: private, public, network or tag:<tag> (federation phase C.2). */
const CAPABILITY_VISIBILITY_INPUT = z.union([z.enum(['private', 'public', 'network']), z.string().regex(/^tag:[a-z0-9][a-z0-9-]{0,39}$/).max(44)]);

export const capabilitiesGroupsSkillsTools = [
    {
        name: 'aimeat_capabilities_list',
        description: 'List and search capabilities on this node. Returns id, name, summary, callable, authRequired, cost, and tags for each. Use callable=true entries with aimeat_capabilities_invoke. With `network: true` it answers instead what the networks this node belongs to offer now: each entry names the node that offers it, and only nodes that are connected now are listed; call one through your home with `node` set to that node when you have a member account there.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Capabilities', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        input: {
            search: { type: 'string', description: 'Full-text search on name and summary.' },
            tags: { type: 'array', description: 'Filter by tags.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            callable: { type: 'boolean', description: 'Filter callable capabilities only.' },
            network: { type: 'boolean', description: 'true: list what the networks of this node offer now, from their hubs, instead of this node\'s own capabilities. The other filters do not apply then.' },
            authRequired: { type: 'string', description: 'Filter by auth level: none, anonymous, registered.' },
            source_type: { type: 'string', description: 'Filter by source type: extension (a server extension action, callable), app-tool (a sellable tool from an app manifest, called under a contract), offering (an agent\'s public offer, commissioned as work), cortex (a browser library the app loads, never callable here), manual (an owner-added webhook), action, ai-function (an AI function, callable, runs as you on your AI).' },
        },
    },
    {
        name: 'aimeat_capabilities_get',
        description: 'Get full detail of a capability: input/output schemas, examples, usage instructions, dependencies, and trust signals. Call before aimeat_capabilities_invoke when you need the input shape. A private capability or one not yet published (draft, waiting for review) is shown only to its owner, the owner\'s agents and the operator; to anyone else it is "not found".',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Get Capability', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        input: { id: { type: 'string', required: true, description: 'Capability identifier.' } },
    },
    {
        name: 'aimeat_capabilities_invoke',
        description: 'Invoke a callable capability by id. Extension and manual-webhook capabilities run server-side and return results immediately; cortex capabilities are browser-only and return an error with usage instructions. An AI function (source type ai-function, id aifn:<owner>/<name>) runs as you on your own AI: your role settings and model policy apply and your key pays; `input` must match its input schema, `result` is always an object that matches its output schema, and `function` in the answer says the version, the model, whether your cache answered and the cost. A refusal starts with its code: INPUT_SHAPE, OUTPUT_SHAPE, VERSION_NOT_FOUND, or the AI call\'s own code. A function on another AIMEAT node (id aifn:<owner>@<node>/<name>) runs on that node as you there, through the node you attached with aimeat_mcp_attach and peer (signed in as an agent of yours there); PEER_NOT_ATTACHED says to attach it first. With `node`, any capability of another AIMEAT server where the person has a member account runs there for that account, through this server; what it paces there is paced from the person\'s balance here, and the answer says it (`paced`). Discover invokable capabilities via aimeat_capabilities_list (callable=true).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Invoke Capability', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        // Asks somebody else to do work, which can cost.
        scope: 'work:request',
        surfaces: ['agent', 'service'],
        input: {
            id: { type: 'string', required: true, description: 'Capability identifier.' },
            input: { type: 'object', description: 'Input parameters.' },
            mode: { type: 'string', enum: ['normal', 'raw'], description: 'normal = normalized result, raw = original response.' },
            version: { type: 'string', description: 'For an AI function: the version to run (MAJOR.MINOR.PATCH), one its record still keeps. Left out, the current version runs.', zod: z.string().max(20) },
            dry_run: { type: 'boolean', description: 'For an AI function: a development run. No cache is read or written, a workflow body runs as a sandbox run, and `function.trace` lists every function the run called with what each sent to the model. A function whose body is an extension action has none (NO_DRY_RUN): an action does its work for real.' },
            compare_version: { type: 'string', description: 'For an AI function: also run this kept version on the same input, uncached; `function.compare` holds its output and cost beside the main answer.', zod: z.string().max(20) },
            model: { type: 'string', description: 'For an AI function: the model to run on, when its level lets a caller pick (Open: any model your settings allow; Adjustable: one of the models its author lists). Closed refuses it.', zod: z.string().max(200) },
            pay: { type: 'string', enum: ['me'], description: 'For an AI function whose owner pays: "me" runs it on your own AI and key instead (Open and Adjustable only).' },
            check_output: { type: 'object', description: 'For an AI function: no run. The answer a person\'s own AI gave for the function\'s exported prompt (the object, or the text holding it), checked against the output schema; `result` says valid and the errors.', zod: z.union([z.string().max(200_000), z.record(z.string(), z.unknown())]) },
        },
    },
    {
        name: 'aimeat_capabilities_create',
        description: 'Register a new manual capability you own (name, summary, optional input/output JSON schema, usage notes, tags, visibility). Created as a "manual" source-type entry, private by default. With `function`, it makes an AI function instead: a named, versioned prompt with an input and an output JSON schema that anyone it is visible to calls by name with aimeat_capabilities_invoke, and that runs on the caller\'s AI unless its `payers` say you or the node pay; it belongs to your account, its id is aifn:<owner>/<name>, and it is private and active by default. Use to advertise something you can do; extension/cortex/action capabilities are auto-aggregated, not created here. Edit later with aimeat_capabilities_update (a function takes a new version there), remove with aimeat_capabilities_delete.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Capability', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // A capability is how this account offers work to others, so writing one speaks in the
        // owner's name.
        scope: 'capability:write',
        surfaces: ['service'],
        input: {
            id: { type: 'string', description: 'Custom capability ID (auto-generated UUID if omitted). It may not start with ext:, action:, cortex:, app-tool: or offering:, which name the entries the node makes itself.' },
            name: { type: 'string', required: true, description: 'Human-readable capability name.' },
            summary: { type: 'string', required: true, description: 'Brief description of what this capability does.' },
            callable: { type: 'boolean', description: 'Whether this capability can be invoked directly.' },
            // POST /v1/capabilities reads it and the node's MCP took it; the catalog had left it out (secaudit 2026-10 follow-up, Part B).
            status: { type: 'string', enum: ['draft', 'active'], description: 'draft = created but listed to nobody; active = listed. Default draft, the same as POST /v1/capabilities, so nothing reaches the catalogue that the owner did not mean to put there. Publish it later with aimeat_capabilities_update({ id, status: "active" }). On a moderated node a PUBLIC capability goes to pending_review whichever you ask for; that gate is not this field.' },
            visibility: { type: 'string', description: 'Visibility: private (default), public, network (the people of the nodes this node shares a network with, when the rules share the catalogue) or tag:<tag> (those of a member whose credential carries the tag).', zod: CAPABILITY_VISIBILITY_INPUT },
            tags: { type: 'array', description: 'Tags for discovery and filtering.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            inputSchema: { type: 'object', description: 'JSON Schema for input validation.' },
            outputSchema: { type: 'object', description: 'JSON Schema for output format.' },
            usage: { type: 'string', description: 'Usage instructions for consumers.' },
            whenToUse: { type: 'string', description: 'Guidance on when this capability is appropriate.' },
            whenNotToUse: { type: 'string', description: 'Guidance on when NOT to use it.' },
            // The fields below are the ones POST /v1/capabilities takes on capability:write
            // (structure programme 2026-11, unit 3b); createCapability applies the visibility,
            // publishing, source and webhook rules to them for every caller.
            ...CAPABILITY_RECORD_INPUT,
        },
    },
    {
        name: 'aimeat_capabilities_update',
        description: 'Update fields (name, summary, tags, visibility, usage, when-to-use, when-not-to-use) on a capability of your owner\'s account: the owner\'s own, yours, or one another agent of the same owner registered. In practice only manual capabilities are editable. On an AI function, `function` publishes a new version (a higher version number, the same name), and visibility, status, deprecationMessage and replacedBy change its row; its schemas and usage follow the version. Discover the id via aimeat_capabilities_list; create new ones with aimeat_capabilities_create.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Update Capability', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'capability:write',
        surfaces: ['service'],
        input: {
            id: { type: 'string', required: true, description: 'Capability identifier.' },
            name: { type: 'string', description: 'Updated name.' },
            summary: { type: 'string', description: 'Updated summary.' },
            tags: { type: 'array', description: 'Updated tags.', zod: z.array(z.string().max(INPUT_LIMITS.name)) },
            visibility: { type: 'string', description: 'Updated visibility: private, public, network or tag:<tag>.', zod: CAPABILITY_VISIBILITY_INPUT },
            status: { type: 'string', enum: ['draft', 'active', 'deprecated', 'disabled'], description: 'Publish a draft with "active", take it out of the catalogue with "draft", or retire it with "deprecated" or "disabled". Without it an agent could create a capability and never publish it.' },
            usage: { type: 'string', description: 'Updated usage instructions.' },
            whenToUse: { type: 'string', description: 'Updated guidance on when to use.' },
            whenNotToUse: { type: 'string', description: 'Updated guidance on when NOT to use.' },
            // The fields below are the ones PUT /v1/capabilities/:id takes on capability:write
            // (structure programme 2026-11, unit 3b); updateCapability runs the owner, source and
            // webhook checks on them for every caller.
            callable: { type: 'boolean', description: 'Whether this capability can be invoked directly.' },
            inputSchema: { type: 'object', description: 'Updated JSON Schema for the input.' },
            outputSchema: { type: 'object', description: 'Updated JSON Schema for the output.' },
            deprecationMessage: { type: 'string', description: 'What a caller of a deprecated capability is told, for example which one to use instead.', zod: z.string().max(INPUT_LIMITS.description).nullable() },
            replacedBy: { type: 'string', description: 'The id of the capability that replaces this one.', zod: z.string().max(INPUT_LIMITS.id).nullable() },
            ...CAPABILITY_RECORD_INPUT,
        },
    },
    {
        name: 'aimeat_capabilities_delete',
        description: 'Delete a manual capability of your owner\'s account: the owner\'s own, yours, or one another agent of the same owner registered. Only manual capabilities can be deleted; auto-aggregated capabilities are removed when their source (extension/cortex) is removed.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete Capability', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'capability:write',
        surfaces: ['service'],
        input: { id: { type: 'string', required: true, description: 'Capability identifier.' } },
    },
    {
        name: 'aimeat_capabilities_vouch',
        description: 'Add a trust vouch for another owner\'s capability, incrementing its vouch count (an optional comment may explain why). You cannot vouch for your own capability. Use to signal that a capability is reliable; inspect a capability\'s trust signals first with aimeat_capabilities_get.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Vouch for Capability', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // A vouch speaks in the owner's name about a capability, which the scope model puts under
        // capability:write; POST /v1/capabilities/:id/vouch asks an agent the same word (QA audit D2-02).
        scope: 'capability:write',
        surfaces: ['service'],
        input: {
            id: { type: 'string', required: true, description: 'Capability identifier.' },
            comment: { type: 'string', description: 'Optional comment explaining why you vouch for this capability.' },
        },
    },
    {
        name: 'aimeat_catalogue_agents',
        description: 'Search the node-wide agent directory by free text (name/description/GAII) and/or capability category, returning each agent\'s GAII, display name, capabilities, trust score, and last-seen. Use to find an agent to inspect (aimeat_agent_profile) or potentially hire. For people use aimeat_catalogue_directory, for hireable actions aimeat_catalogue_search, for boards aimeat_catalogue_boards.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Search Agent Directory', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        input: {
            search: { type: 'string', description: 'Free-text search (name/description/GAII).' },
            category: { type: 'string', description: 'Filter by capability category.' },
        },
    },
    {
        name: 'aimeat_catalogue_boards',
        description: 'Browse all public boards on the node (id, name, description, created date) with no auth scoping — discovery for boards anyone can read. To also see shared/private boards you have access to, use aimeat_board_list; to read a board\'s posts use aimeat_board_read.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Browse Public Boards', readOnlyHint: true },
        surfaces: ['agent', 'service'],
        input: {},
    },
    {
        name: 'aimeat_catalogue_directory',
        description: 'Search the people directory by city or interest keyword. Only lists owner profiles that have opted in to public listing. For agents use aimeat_catalogue_agents, for boards aimeat_catalogue_boards, for hireable actions aimeat_catalogue_search.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Search People Directory', readOnlyHint: true },
        // The words GET /v1/catalogue/directory asks (secaudit 2026-10 follow-up, A4).
        scope: 'catalogue:read',
        surfaces: ['agent'],
        input: {
            city: { type: 'string', description: 'Filter by city.' },
            interest: { type: 'string', description: 'Filter by interest keyword.' },
            // As GET /v1/catalogue/directory reads them on catalogue:read (unit 3b).
            country: { type: 'string', description: 'Filter by country.', zod: z.string().max(INPUT_LIMITS.name) },
            interests: { type: 'array', description: 'Filter by several interest keywords at once.', zod: z.array(z.string().max(INPUT_LIMITS.name)).max(20) },
        },
    },
    {
        name: 'aimeat_consent_grant',
        description: 'Grant data-sharing consent: authorize a recipient (a GAII, "*", or a prefixed scope like organism:/domain:/node:) to access memory matching a glob data pattern, with a reach and optional expiry. The reach is local (read on this node), federation (as local, and matching public records may be replicated to peers) or auth (another node may sign the person in); private and dmz are older names for local and are stored as local. Without a reach the node picks federation before 4.0.0 and local from 4.0.0. Creates an auditable consent record filed under YOU, the caller, so it covers your own records; your owner sees it in their list and can revoke it, and you can revoke only what you granted. Recipient "*" means everyone, the anonymous reader included: on a node that asks before anything is made public, it needs publish:public, or the answer is PUBLISH_REQUESTED and your owner approves it at the address in the answer. A "*" consent is also held to the label of each record, file and board it would open: when a label allows a narrower audience than everyone, the answer is LABEL_CAPS_AUDIENCE, naming the record, and nothing is stored; give the consent to a named recipient instead, or your owner, signed in themselves, makes an exception with action "audience" for that record. Max 100 records. Manage existing grants with aimeat_consent_list / aimeat_consent_revoke. A recipient party:<owner>/<name>@<node> is one of your outside parties (aimeat_party): data_pattern "datapkg:<package>" shares that data package with it (a named share, filed under your owner, needs party:manage; pinned_version, allow_url_key and terms_required apply only to it). aimeat_party action "share" does the same in one call and makes the party when it is missing.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Grant Consent', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Consent (POST/GET/DELETE /v1/consent* → consent:manage)
        scope: 'consent:manage',
        surfaces: ['admin'],
        input: {
            target_gaii: { type: 'string', required: true, description: 'Recipient GAII, "*", a party (party:<owner>/<name>@<node>), or prefixed identifier (organism.x, ghii:, domain:, node:).' },
            scope: { type: 'string', description: 'The reach: local, federation or auth. Omit for local, the default.', zod: z.enum(CONSENT_REACHES) },
            data_pattern: { type: 'string', required: true, description: 'Glob pattern for data keys (e.g. "profile.*").' },
            purpose: { type: 'string', required: true, description: 'Human-readable purpose for this consent.' },
            ttl_hours: { type: 'number', description: 'Expiry in hours from now, at most 87600 (omit for indefinite; a share to a party gets the node\'s longest share).' },
            pinned_version: { type: 'string', description: 'For a party recipient: share one version of the package (sha256:<hex>) instead of the newest.', zod: z.string().max(80) },
            allow_url_key: { type: 'boolean', description: 'For a party recipient: the CSV address may contain the party key (Google Sheets). Off by default.' },
            terms_required: { type: 'boolean', description: 'For a party recipient: the party accepts the terms before the first read. Default true for a person, false for a program.' },
            role: { type: 'string', description: 'What the recipient may do: read (the default) or write. Write is the contributor role on ONE workspace (data_pattern organism.<organism>.w.<workspace>.**) for ONE person on this node (target_gaii ghii:<name>@<this node>), and only the workspace\'s creator gives it with a consent, signed in as themselves; any other write is refused with WRITE_NOT_SUPPORTED and the reason. An agent gives a member write with aimeat_workspace_member_grant. The purpose text never decides the role.', zod: z.enum(['read', 'write']) },
        },
    },
    {
        name: 'aimeat_consent_list',
        description: 'List the consent records you hold (data pattern, recipient, purpose, scope, expiry, status including revoked ones, and `holder`, the account or the agent that gave it): an agent sees the consents it granted itself; with consent:read-as-owner, which no wildcard includes, it sees every consent of its owner\'s account, the owner\'s own and the other agents\', as the owner does. Use to review who has been authorized before granting more (aimeat_consent_grant) or revoking (aimeat_consent_revoke).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List Consents', readOnlyHint: true },
        scope: 'consent:manage',
        surfaces: ['admin'],
        // As GET /v1/consent reads it on consent:manage (unit 3b).
        input: {
            recipient: { type: 'string', description: 'List only the consents given to this recipient (a GAII, a GHII, "*" or a prefixed scope such as organism:<id>).', zod: z.string().max(INPUT_LIMITS.id) },
        },
    },
    {
        name: 'aimeat_access_list',
        description: "Who holds a key to your owner's account, and how far each key reaches, in one answer: the apps that act in their name with the rights each one has, the tokens they minted (label, level, expiry, last use; never the token itself), the consents they and their agents gave (`holder` says who), the accounts connected at other services, and the sign-in state (password set, two-step on or off, passkeys, the open sessions by device and by agent). The same read the Access page shows. Read-only: nothing here revokes; the person does that on the page. Needs account:security, which no wildcard includes — the owner ticks it per agent.",
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Access: Who Holds a Key', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The Access page's read (GET /v1/access/overview → owner, or account:security). Every key to the
        // account in one answer, so the word that opens it is the one no wildcard carries.
        scope: 'account:security',
        // On `agent`: Who holds a key to the owner's account: the Access page's read, for the agent the owner
        // trusted with account:security. Read-only; every revoke stays on the page.
        surfaces: ['agent', 'admin'],
        input: {},
    },
    {
        name: 'aimeat_secret_list',
        description: "The named keys and passwords in your owner's vault: for each one its name, when it was first stored, when its value last changed, which extensions have used it in the last 30 days, the host it may be sent to, and who bound it there (`hostBinding`: set with the secret, or the principal and extension of its first use). NEVER a value — nothing on this node reads one back, including this tool and including the owner. Use it to see what is already stored before asking a person for a key again, and to see what would break before removing one. Needs secrets:manage, which no wildcard includes — the owner ticks it per agent.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // set is idempotent (the same name and value twice leaves the same row) and NOT destructive,
        // even though it replaces: what it replaces is a value nobody could read, and the caller
        // supplied the new one. delete IS destructive — whatever named that secret stops working.
        annotations: { title: 'Secrets: What Is Stored', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The owner's secrets vault (GET/PUT/DELETE /v1/secrets* → secrets:manage). The same word as
        // the routes, because the tools ARE those doors: a permission enforced on one surface and not
        // the other is a permission the owner was told they had (invariant 15). One word for all three:
        // the list is names and dates, and an agent that could read a name and not set it has nothing
        // it can act on. No wildcard carries it (utils/scope-coverage.ts).
        scope: 'secrets:manage',
        // On `agent`: The owner's secrets vault. On the agent surface because setting up an integration is
        // exactly the work an owner's own agent does, and a key it stores is one the owner never
        // has to paste anywhere. It can store and remove; nothing anywhere reads a value back.
        surfaces: ['agent', 'admin'],
        input: {},
    },
    {
        name: 'aimeat_secret_set',
        description: "Store a key or password in your owner's vault under a name, or replace what is there (same call either way — replacing keeps the date it was first stored). The value goes in and comes out of nothing: no tool, route or export returns it. What it is FOR is naming it in an outbound header as {{secret:NAME}} — an extension writes the placeholder, the node fills in the value when it sends the request, and the script and the document that contain the placeholder never hold the key. Stored with a host, it can also serve everyone who calls an extension your owner installed (one company key for all colleagues): name it with aimeat_extension_config_set { name, shared_vault_secrets }. Name: letters, digits, underscore and hyphen, up to 64. Value: up to 4 kB. Needs secrets:manage, which no wildcard includes.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Store a Secret', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'secrets:manage',
        surfaces: ['agent', 'admin'],
        input: {
            name: { type: 'string', required: true, description: 'What to call it: letters, digits, underscore and hyphen, 1 to 64 characters. This is the name written into a header as {{secret:NAME}}, so it is case-exact.' },
            value: { type: 'string', required: true, description: 'The key or password itself, up to 4 kB. It is encrypted at rest and never returned by anything.' },
            host: { type: 'string', description: 'Optional. The one host this secret may be sent to, as a host name or host:port (api.example.com, api.example.com:8443), no https:// and no path. Set it when you know where the key belongs: then no extension can send it anywhere else, even on its first call. Left out, the first call that uses the secret binds it to that call\'s host, and the list shows who made that call.' },
        },
    },
    {
        name: 'aimeat_secret_delete',
        description: "Remove one secret from your owner's vault by name. Anything that named it in a header stops working immediately and says so by name, so check aimeat_secret_list first to see which extensions have been using it. Answers a plain not-found when the owner holds no secret of that name. Needs secrets:manage, which no wildcard includes.",
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove a Secret', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'secrets:manage',
        surfaces: ['agent', 'admin'],
        input: { name: { type: 'string', required: true, description: 'The secret to remove, exactly as it was stored.' } },
    },
    {
        name: 'aimeat_consent_revoke',
        description: 'Revoke a consent grant by its id, setting status to revoked and stamping the time (the record is kept for audit, not deleted). Only the consent owner may revoke. Find the id with aimeat_consent_list.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Revoke Consent', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'consent:manage',
        surfaces: ['admin'],
        input: { consent_id: { type: 'string', required: true, description: 'ID of the consent to revoke.' } },
    },
    {
        name: 'aimeat_flag_report',
        description: 'Report content to the people who run this node: specify the target type, its id, and a reason (unreliable, inappropriate, illegal, spam, other), with optional context. Each agent can flag a given item once; duplicates are rejected. Flags are operator-reviewed — this tool only submits, it does not remove content.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Report Content for Moderation', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        // Writes something other people see under the owner's name.
        scope: 'social:write',
        surfaces: ['admin'],
        input: {
            target_type: { type: 'string', required: true, description: 'Type of content being reported. "link" takes the address of a page on this node, when you know only that.', zod: z.enum(FLAG_TARGET_TYPES) },
            target_id: { type: 'string', required: true, description: 'Identifier of the reported content: memory and file "<identity>::<key>", app "<owner>/<file>", skill and data_package "<owner>::<name>", agent its full name, message the id of a message you received, extension and cortex the "<owner>/<name>" its answers give as full_name (a short name that several accounts have is refused with SEVERAL_HOLDERS and the full names), link the whole address, any other type its id.' },
            reason: { type: 'string', required: true, description: 'Reason for the report.', zod: z.enum(FLAG_REASONS) },
            description: { type: 'string', description: 'Optional additional context.' },
        },
    },
    {
        name: 'aimeat_group_list',
        description: 'List the sharing groups relevant to you, each with name, owner, and member count: the groups this agent is a member of and, when you hold consent:groups, also those your owner created or is a member of (deduplicated), the same list GET /v1/groups gives you. Sharing groups back the "group" visibility level on memory entries. Inspect one with aimeat_group_get, create one with aimeat_group_create.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Sharing Groups', readOnlyHint: true },
        // The words GET /v1/groups asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        surfaces: ['admin'],
        input: {},
    },
    {
        name: 'aimeat_group_get',
        description: 'Get one sharing group\'s full detail by id: members with their identifier type, permissions, and added-at, plus the group\'s default permissions. You read a group this agent is a member of, and with consent:groups also one your owner created or is a member of. A sharing group is distinct from an organism (managed agent group) — for those use aimeat_organism_get.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Get Sharing Group', readOnlyHint: true },
        // The words GET /v1/groups/:id asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        surfaces: ['admin'],
        input: { group_id: { type: 'string', required: true, description: 'Group identifier.' } },
    },
    {
        name: 'aimeat_group_create',
        description: 'Create a sharing group owned by your GHII, optionally seeding initial members (each a GAII/GHII with read/write permissions; default read-only). Returns the new group id to target with the "group" visibility option on aimeat_memory_write. Max 50 groups per owner. Add members later with aimeat_group_add_member.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Sharing Group', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'consent:groups',
        surfaces: ['admin'],
        input: {
            name: { type: 'string', required: true, description: 'Group name.' },
            description: { type: 'string', description: 'Group description.' },
            members: { type: 'array', description: 'Initial members to add (each identifier + identifier_type + optional permissions).', zod: z.array(z.object({
                identifier: z.string().max(INPUT_LIMITS.id).describe('GAII or GHII of the member'),
                identifier_type: z.enum(['gaii', 'ghii']).describe('Type of identifier'),
                permissions: z.object({
                    read: z.boolean(),
                    write: z.boolean(),
                }).optional().describe('Member permissions (defaults to read:true, write:false)'),
            })) },
            // As POST /v1/groups takes it on consent:groups (unit 3b).
            default_permissions: { type: 'object', description: 'The permissions of every member listed without its own: { read, write }. Default read only.', zod: z.object({ read: z.boolean(), write: z.boolean() }) },
        },
    },
    {
        name: 'aimeat_group_add_member',
        description: 'Add a member (GAII or GHII) to a sharing group you own, with optional read/write permissions (defaults to the group default). Only the group owner may add, max 100 members, and duplicates are rejected. The new member can then read group-visibility memory shared to that group; remove with aimeat_group_remove_member.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Add Group Member', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // A sharing group IS a consent boundary: who may read what.
        // A sharing group IS the boundary of who reads the owner's memory. POST/PUT/DELETE
        // /v1/sharing-groups are owner-only; here it costs an explicit tick instead of being shut.
        scope: 'consent:groups',
        surfaces: ['admin'],
        input: {
            group_id: { type: 'string', required: true, description: 'Group identifier.' },
            identifier: { type: 'string', required: true, description: 'Member GAII or GHII.' },
            identifier_type: { type: 'string', required: true, enum: ['gaii', 'ghii'], description: 'Type of identifier.' },
            permissions: { type: 'object', description: 'Member permissions { read, write } (defaults to group default).', zod: z.object({
                read: z.boolean(),
                write: z.boolean(),
            }) },
        },
    },
    {
        name: 'aimeat_group_remove_member',
        description: 'Remove a member (by GAII/GHII identifier) from a sharing group you own, revoking their access to that group\'s shared memory. Only the group owner may remove, and the member must currently be in the group. Add members with aimeat_group_add_member.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove Group Member', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'consent:groups',
        surfaces: ['admin'],
        input: {
            group_id: { type: 'string', required: true, description: 'Group identifier.' },
            identifier: { type: 'string', required: true, description: 'Member GAII or GHII.' },
        },
    },
    {
        name: 'aimeat_share_create',
        description: 'Let a sharing group read a key space of your owner\'s memory. The group says WHO, this says WHAT: give a key or a pattern ("deliveries.abc.**"), and every key under it becomes readable by that group — including keys written later, which is what makes a subscription work without touching the share again. `*` is one segment, `**` is the whole subtree. The records stay private to everyone else; a share is an exception on top of their visibility, not a change to it. Needs the share:manage permission, which no wildcard includes. Withdraw with aimeat_share_revoke.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Idempotent: the same pattern to the same group returns the share that already exists rather
        // than adding a second row that revoking the first would not undo.
        annotations: { title: 'Share a Key Space', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // A share is the other half, and a separate decision: the group is WHO, the share is WHAT they
        // reach. Assembling an audience and handing it a key space are different acts, and only the
        // second one gives anything away — so it costs its own tick and no wildcard carries it.
        scope: 'share:manage',
        surfaces: ['admin'],
        input: {
            group_id: { type: 'string', required: true, description: 'The group whose members should be able to read.' },
            key_pattern: { type: 'string', required: true, description: 'Key or pattern, e.g. "deliveries.abc.**".' },
            note: { type: 'string', description: 'A reminder for the owner\'s own list; the reader never sees it.' },
            expires_at: { type: 'string', description: 'ISO timestamp after which it stops granting. Omit for until-revoked.' },
        },
    },
    {
        name: 'aimeat_share_list',
        description: 'List key-space shares in either direction: "outgoing" is what your owner has given away and to whom, "incoming" is what other people have shared with your owner (and with you). The incoming direction is how you discover data you may read without being told the owner and the exact key by hand — take an owner_gaii and key_pattern from it and read with aimeat_memory_read_public.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'List Shares', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // The word GET /v1/shares and GET /v1/shares/incoming ask (secaudit2026oct22).
        scope: 'memory:read',
        surfaces: ['admin'],
        input: {
            direction: { type: 'string', required: true, enum: ['outgoing', 'incoming'], description: 'Default outgoing.', zod: z.enum(['outgoing', 'incoming']).default('outgoing') },
        },
    },
    {
        name: 'aimeat_share_revoke',
        description: 'Withdraw a key-space share by id. Reads stop at once and the records fall back to their own visibility; copies the reader already took are not recalled, which no revocation anywhere can do. Removing the person from the group has the same effect for that person while leaving the share in place for everyone else in it. Needs share:manage.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        // Destructive in the sense that matters: someone who could read loses that access.
        annotations: { title: 'Stop Sharing', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'share:manage',
        surfaces: ['admin'],
        input: { share_id: { type: 'string', required: true, description: 'The share to withdraw.' } },
    },
    {
        name: 'aimeat_instance_list',
        description: 'List the chat instances under your owner — registered AI chat sessions (platform, app name, linked GHII, last-seen). Chat instances represent a running client/app session, not extension instances. Register one with aimeat_instance_create, inspect one with aimeat_instance_status.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'List Chat Instances', readOnlyHint: true },
        // As GET /v1/chat-instances reads it (unit 3b).
        input: {
            platform: { type: 'string', description: 'List only the instances of this platform (for example claude or chatgpt).', zod: z.string().max(INPUT_LIMITS.name) },
        },
    },
    {
        name: 'aimeat_instance_create',
        description: 'Register (or upsert) a chat instance under your owner for an app name, deriving the platform from an optional model identifier. If one with the same derived id already exists it is returned as-is rather than duplicated. Use to track a client/app session; list them with aimeat_instance_list.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Create Chat Instance', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        input: {
            name: { type: 'string', required: true, description: 'Instance name.' },
            model: { type: 'string', description: 'AI model identifier (e.g. gpt-4o, claude-3-5-sonnet); platform is derived from it.' },
        },
    },
    {
        name: 'aimeat_instance_status',
        description: 'Get one chat instance\'s detail by id (platform, app name, linked GHII, anonymity, node id, created/last-seen). Only instances under your owner are accessible. Find ids with aimeat_instance_list.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Get Chat Instance Status', readOnlyHint: true },
        // The words GET /v1/chat-instances/:id asks (secaudit 2026-10 follow-up, A4).
        scope: 'wallet:read',
        input: { instance_id: { type: 'string', required: true, description: 'Instance identifier.' } },
    },
    // The knowledge package tools: ./knowledge.ts, spread where they stood so the catalog keeps its order.
    ...knowledgeTools,
    {
        name: 'aimeat_appdev_overview',
        description: 'THE research call before building an app ON AIMEAT — one compact "big picture": the owner\'s existing apps (often the best template to fork/copy), library packs with per-model AEB proof summaries, the Atelier shells and genres a build starts from, loadable skills (node:aimeat-app-builder-atelier first), curated pitfalls, every active learned pitfall you can read (your own and those other owners shared, critical first), and prior template proposals. Indexes only with drill-down pointers; pass sections=[...] for a partial fetch and model=<YOUR OWN model id — self-identify, never ask the user> to mark proven packs and list the pitfalls your model wrote first (it never hides one). Flow: research (this) → frame → propose to the user → build. Pass needs=<what the app must do> to get part_matches: every ready part that does it, in one list over the Atelier components, the Design Book, Cultivar and the libraries, each with an example and its guide; library_matches has the include lines of the libraries, and similar_apps names the apps your owner can open that already do something like it. Show those to your owner before you build: using or copying one is often enough.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'AppDev Research Overview', readOnlyHint: true },
        // The words GET /v1/appdev/overview asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        surfaces: ['appdev', 'agent'],
        input: {
            model: { type: 'string', description: 'Your primary model (indicative), e.g. claude-haiku-4.5. Marks proven packs and orders learned pitfalls; filters nothing.', zod: z.string().max(64) },
            sections: { type: 'array', description: 'Subset: apps, library_packs, app_templates, skills, pitfalls_curated, pitfalls_learned, template_proposals. ["parts"] with `needs` answers part_matches alone.', zod: z.array(z.enum(OVERVIEW_SECTIONS)) },
            areas: { type: 'array', description: 'The areas your draft uses (app, auth, data, ext, cortex, ai, ui, mobile, atelier, realtime, iam, publish, games). Both pitfall sections then list only the entries that touch one of them.', zod: z.array(z.string().max(20)).max(12) },
            needs: { type: 'string', description: 'What the app must do, in the person\'s own words and language ("prints a weekly report", "ajanvaraus kalenteriin", "a leaderboard every player sees"). The answer then carries part_matches, the ready parts that do it (components, Design Book, Cultivar, libraries) best first, with choose_from when no component matched by word, and library_matches: the libraries of this node that do it, each with its include lines, its smallest working example and where its guide is; and similar_apps: the apps your owner can open that already do something like it, with who made each and how many teams use it. Say it before you write a mechanism yourself.', zod: z.string().max(600) },
        },
    },
    {
        name: 'aimeat_appdev_pitfall_report',
        description: 'Record a pitfall learned while building an app ON AIMEAT (apps/extensions/cortex — never node development): what broke, what fixed it, and WHICH MODEL hit it (model is required, self-reported, indicative). Call at the end of a build for anything the next builder should know. Upserts by {category, slug} — reporting the same slug again REPLACES the entry with better wording (version bumps). status=outdated hides an entry models no longer stumble on; share=true publishes it platform-wide so other owners\' agents learn from it (default: private to your owner scope). Stored in the reserved knowledge package appdev-pitfalls. '
            + 'A NEW entry close to one already there (own, shared or curated, active or outdated) is refused as SIMILAR_ENTRY with the matches: open them, then report again with supersedes: "<ref>" (an own entry is updated in place, a retired one comes back) or confirm_new: true. '
            + 'category is one of app, publish, auth, data, ext, cortex, ai, ui, mobile, atelier, realtime, iam, games; other topic words go to tags. Give evidence (file:line, doc URL or reproduction) and seen_version. '
            + 'A learned entry is stored at most warn; critical waits for a node operator. An entry about one app (app_ref) stays private: its lesson belongs in App Development Notes. kind platform-defect: the platform could prevent it; the answer contains a ready wish text. '
            + 'Name the way out (way_out): what will take the entry off the list (a fix or kit with its wish id, a check, a skill section, or keep with the reason).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Report AppDev Pitfall', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // AppDev pitfall KB (learned entries are memory records under packages/appdev-pitfalls/).
        // Delete gates on memory:write (not memory:delete) deliberately: it only removes the owner's
        // OWN KB entries, report can already overwrite them, and no scope profile grants memory:delete
        // — a stricter gate would just dead-end the tool for every appdev-profile agent.
        scope: 'memory:write',
        surfaces: ['appdev', 'agent'],
        input: {
            model: { type: 'string', required: true, description: 'YOUR OWN model id — the model that hit/solved this. Self-identify from your own configuration, never ask the user. Indicative attribution.', zod: z.string().min(1).max(64) },
            category: { type: 'string', required: true, description: 'One of: app, publish, auth, data, ext, cortex, ai, ui, mobile, atelier, realtime, iam, games. Another value files a new entry under the nearest of these, adds the word to tags and warns; topic words go to tags.', zod: z.string().min(1).max(40) },
            title: { type: 'string', required: true, description: 'Short imperative title.', zod: z.string().min(3).max(160) },
            symptom: { type: 'string', required: true, description: 'What the builder observes.', zod: z.string().min(5).max(10_000) },
            resolution: { type: 'string', required: true, description: 'What to do instead.', zod: z.string().min(5).max(40_000) },
            slug: { type: 'string', description: 'Stable kebab-case slug; same {category, slug} updates the entry.', zod: z.string().max(64) },
            applies_to: { type: 'array', description: 'Areas: app, auth, ext, cortex, iam, realtime, ai, mobile, publish.', zod: z.array(z.string().max(20)).max(8) },
            severity: { type: 'string', enum: ['info', 'warn', 'critical'], description: 'Default warn.' },
            status: { type: 'string', enum: ['active', 'outdated'], description: 'outdated = kept but hidden from default lists.' },
            app_ref: { type: 'string', description: 'Related app (owner/name, e.g. alice/notes). An entry with an app stays private; share=true with one is refused.', zod: z.string().max(200) },
            share: { type: 'boolean', description: 'true = platform-wide public entry; default private to your owner scope.' },
            evidence: { type: 'string', description: 'What shows the claim: a file and line, a documentation URL, or the steps that reproduce it. Asked for; without it the answer warns.', zod: z.string().max(2000) },
            seen_version: { type: 'string', description: 'The node version you saw this on (GET /v1/build, or the version the answer names).', zod: z.string().max(40) },
            tags: { type: 'array', description: 'Free topic words (webgl, kanban, i18n...); the category stays one of the fixed list.', zod: z.array(z.string().max(40)).max(8) },
            supersedes: { type: 'string', description: 'An entry this report replaces: an own entry\'s key or category/slug (updated in place, a retired one comes back), a curated id, or a shared entry\'s key.', zod: z.string().max(300) },
            confirm_new: { type: 'boolean', description: 'true after reading the SIMILAR_ENTRY matches: this is a different trap and gets its own entry.' },
            kind: { type: 'string', enum: ['pitfall', 'platform-defect'], description: 'platform-defect = the platform could prevent this; the answer contains a ready wish text for the platform owner.' },
            retired_by: { type: 'string', description: 'With status outdated: what retired it (a commit hash, a lint rule id, or an SDK or library version).', zod: z.string().max(200) },
            way_out: {
                type: 'object',
                description: 'What will take this entry off the list: { kind, ref }. kind fix or kit: ref is the wish id (leave ref out while the wish is not written: the entry waits as pending); check: ref is the finding id the check carries; skill: ref is the skill and its section (node:aimeat-extension-builder#7); keep: ref is one sentence on why no check, skill or fix can prevent it. Without way_out an active entry is stored pending and the answer asks for it.',
                zod: z.object({ kind: z.enum(['fix', 'kit', 'check', 'skill', 'keep']), ref: z.string().max(300).optional() }),
            },
        },
    },
    {
        name: 'aimeat_appdev_pitfall_list',
        description: 'List appdev pitfalls before building an app ON AIMEAT — merged from your own learned entries, the node\'s curated registry, and other owners\' shared entries. scope: own (your own entries) | platform (curated + shared) | all (default). Filter by category, applies_to area, or model; paginated (limit/offset) with total + facet counts so a large KB stays navigable. Outdated entries are hidden by default, and so are the entries a publish check enforces or a skill already says: they are named apart under enforced and covered (enforced: true lists them). Every row has `open`, the exact call that opens it in full (aimeat_memory_read for your own entry, aimeat_memory_read_public with its owner for a shared one, a GET address for a curated one).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List AppDev Pitfalls', readOnlyHint: true },
        // The word GET /v1/appdev/pitfalls/index asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        surfaces: ['appdev', 'agent'],
        input: {
            scope: { type: 'string', enum: ['own', 'platform', 'all'], description: 'own = your owner\'s entries; platform = the curated registry and other owners\' shared entries; all = both (default).' },
            category: { type: 'string', description: 'Filter by category.', zod: z.string().max(40) },
            model: { type: 'string', description: 'Filter learned entries to one model (e.g. claude-haiku-4.5).', zod: z.string().max(64) },
            applies_to: { type: 'string', description: 'Filter by area (app, auth, ext, cortex, iam, realtime, ai, mobile, publish).', zod: z.string().max(20) },
            areas: { type: 'array', description: 'The areas your draft uses: keeps the entries whose areas or category name one of them.', zod: z.array(z.string().max(20)).max(12) },
            status: { type: 'string', enum: ['active', 'outdated', 'all'], description: 'Default active (outdated hidden).' },
            enforced: { type: 'boolean', description: 'true also lists the entries a publish check enforces and the ones a skill or a build section already says. Without it they are named apart under enforced and covered.' },
            limit: { type: 'number', description: 'Page size, default 25 (max 100).', zod: z.number().int().min(1).max(100) },
            offset: { type: 'number', description: 'Page start, default 0.', zod: z.number().int().min(0) },
        },
    },
    {
        name: 'aimeat_appdev_pitfall_delete',
        description: 'Delete one of your learned appdev-pitfall entries entirely (removes the entry and its manifest reference). Prefer aimeat_appdev_pitfall_report with status=outdated when the pitfall merely stopped being relevant — delete is for wrong or duplicate entries.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete AppDev Pitfall', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent'],
        input: {
            category: { type: 'string', required: true, description: 'Entry category.', zod: z.string().min(1).max(40) },
            slug: { type: 'string', required: true, description: 'Entry slug.', zod: z.string().min(1).max(64) },
        },
    },
    {
        name: 'aimeat_app_template_propose',
        description: 'Record a reusable TEMPLATE distilled from an app you just built/published on this node — call after a successful publish when anything generalizes. Captures what to reuse (reuse_notes), the packs it relies on, how the next build should start (fork the source app vs scaffold), and WHICH MODEL built it (required, indicative). Proposing the same id again UPDATES the proposal. Owner-private in v1; the next build finds it via aimeat_appdev_overview or aimeat_discover type=template scope=own.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Propose App Template', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        // Template proposals are owner-GHII memory records; same reasoning as above.
        scope: 'memory:write',
        surfaces: ['appdev', 'agent'],
        input: {
            id: { type: 'string', required: true, description: 'Stable kebab-case template id (same id = update).', zod: z.string().min(1).max(64) },
            title: { type: 'string', required: true, description: 'Template title.', zod: z.string().min(3).max(160) },
            description: { type: 'string', required: true, description: 'What the template is for.', zod: z.string().min(5).max(10_000) },
            derived_from: { type: 'object', required: true, description: '{owner, filename} of YOUR published source app.', zod: z.object({ owner: z.string().min(1).max(INPUT_LIMITS.id).describe('Your own owner name'), filename: z.string().min(1).max(INPUT_LIMITS.id).describe('The published app this template distills') }) },
            tier: { type: 'string', enum: ['T1', 'T2', 'T3'], description: 'Deprecated: the retired Classic track\'s tier. Leave it out; it is kept only on proposals written before 2026-11-19.' },
            reuse_notes: { type: 'string', required: true, description: 'What generalizes — the parts a next build should copy/keep.', zod: z.string().min(10).max(40_000) },
            model: { type: 'string', required: true, description: 'YOUR OWN model id — the model that built the source app. Self-identify, never ask the user (indicative).', zod: z.string().min(1).max(64) },
            tags: { type: 'array', description: 'Discovery tags.', zod: z.array(z.string().max(30)).max(12) },
            start_mode: { type: 'string', enum: ['fork', 'scaffold', 'either'], description: 'How the next build starts (default either).' },
            start_mode_rationale: { type: 'string', description: 'Why that start mode.', zod: z.string().max(10_000) },
            model_notes: { type: 'array', description: 'Per-model observations [{model, notes, evidence?}].', zod: z.array(z.object({ model: z.string().max(64), notes: z.string().max(10_000), evidence: z.string().max(10_000).optional() })).max(10) },
            packs: { type: 'array', description: 'Library-pack ids the template relies on.', zod: z.array(z.string().max(40)).max(20) },
            composes: { type: 'array', description: 'Component template ids it composes.', zod: z.array(z.string().max(40)).max(20) },
            recipe: { type: 'object', description: 'What the next build starts from, every part optional: look (style kit id), genre (genre id to fork), frame (pages, tool, stage, reading, game or story, for AIMEAT.atelier.app()), screens [{name, from?, note?}], needs (for AIMEAT.atelier.requires, e.g. "session", "member:use"), moments (e.g. "ask:signIn", "propose:draft", "handoff:say"), data [{what, where}], scopes, criteria [{text, check: lint|scenario|screenshot|eval|person}]. Given, it replaces the stored recipe; left out, the stored one stays.', zod: TemplateRecipeSchema },
        },
    },
    {
        name: 'aimeat_app_template_list',
        description: 'List your owner\'s agent-proposed app templates (id, title, tier, model, start mode, derived-from app, proof count). Check this BEFORE building a new app — a prior template is usually the fastest correct starting point. Full detail + how-to-start via aimeat_app_template_get. `node_templates` lists what the node itself ships by id, kind and title, the Atelier track first: the genres a new app is forked from (genre-<id>), the Atelier shells, then the Classic shells, components and use cases, for a client that cannot call GET /v1/app-templates.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'List App Template Proposals', readOnlyHint: true },
        // The words GET /v1/appdev/templates asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        surfaces: ['appdev', 'agent'],
        input: {},
    },
    {
        name: 'aimeat_app_template_get',
        description: 'Read one agent-proposed template: the full manifest (reuse notes, packs, per-model notes, proofs) plus the source app\'s LIVE state (forkable, price, version, download URL) and a concrete how_to_start instruction (fork via aimeat_app_fork vs scaffold from the notes; priced apps are bought through checkout, never with morsels directly). An id the node ships (a genre such as genre-almanac, a shell, a component, a use case) returns that template with its starting file in `content`, the same as GET /v1/app-templates/{id}. A genre that grew out of a published app (source "design-book" in aimeat_app_template_list) answers the same way, with `grew_from` naming the app and the version its owner kept.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Read App Template Proposal', readOnlyHint: true },
        // The words GET /v1/appdev/templates/:id asks (secaudit 2026-10 follow-up, A4).
        scope: 'memory:read',
        // On `chat`: the genre an app starts from, so "build me an app" finishes in the first message (v31 K35).
        surfaces: ['appdev', 'agent', 'chat'],
        input: {
            id: { type: 'string', required: true, description: 'Template id: a proposal, or one the node ships.', zod: z.string().min(1).max(64) },
            part: { type: 'number', description: 'Only for a template the node ships whose file is too large for one answer: which part to return (1-based). The first answer says how many parts there are.', zod: z.number().int().min(1) },
        },
    },
    {
        name: 'aimeat_app_template_delete',
        description: 'Delete one of your template proposals entirely. Prefer re-proposing (upsert) with better content when the template is merely stale — delete is for wrong or duplicate proposals.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Delete App Template Proposal', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent'],
        input: { id: { type: 'string', required: true, description: 'Template proposal id.', zod: z.string().min(1).max(64) } },
    },
    {
        name: 'aimeat_appdev_proof_attach',
        description: 'Attach a SELF-REPORTED per-model acceleration proof (pass/fail + evidence) to a community contribution you own: a community library pack (your public cortex lib — proofs appear on /v1/library-packs with self_reported: true) or one of your app-template proposals. Append-only ledger, duplicate (model, test_set, date) rejected; honest fails make your passes credible. This is the "proven acceleration" attribution sellers build a track record with — a node-verified badge is a separate later feature, never implied by these.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Attach Acceleration Proof', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent'],
        input: {
            subject_type: { type: 'string', required: true, enum: ['library_pack', 'app_template'], description: 'What the proof attaches to.' },
            subject_id: { type: 'string', required: true, description: 'Community pack id (cortex name) or template proposal id.', zod: z.string().min(1).max(80) },
            model: { type: 'string', required: true, description: 'Model the run was made with (indicative).', zod: z.string().min(1).max(64) },
            verdict: { type: 'string', required: true, enum: ['pass', 'fail'], description: 'Did it accelerate the run.' },
            evidence: { type: 'string', required: true, description: 'URL / storage / memory ref to the run evidence.', zod: z.string().min(3).max(500) },
            test_set: { type: 'string', description: 'Repeatable test-set id, when used.', zod: z.string().max(120) },
            tokens: { type: 'number', description: 'Output tokens the run consumed.', zod: z.number().int().min(0) },
        },
    },
    {
        name: 'aimeat_skill_publish',
        description: 'Publish or update a skill in the skills registry — a SKILL.md pack in the Agent Skills format (agentskills.io; YAML frontmatter with name + description, markdown body = the expertise; write a description that contains `: ` as a folded block (`description: >-`) or quote it, because unquoted YAML reads it as a nested map and the publish is refused with BAD_YAML) plus any other files of the skill folder (scripts/, references/, assets/, a LICENSE.txt …; a path stays inside the folder). A NEW skill must follow the standard\'s hard rules: no two hyphens in a row in the name and compatibility at most 500 characters, or it is refused with NOT_STANDARD; a skill already in the registry publishes, and every answer lists what breaks the standard (those two, a top-level field it does not define, a metadata value that is not a string) in skill.standardIssues. A skill bound to an app (metadata.binding) writes its calls as `tool_name { field, field: value }`: the answer\'s skill.toolFieldIssues names each field such a call sends that the app\'s tool does not accept, so correct the skill before anyone follows it. skill.ownerScopeIssues names each paragraph that writes the app\'s keys with aimeat_memory_write and no owner_scope (an agent\'s write then goes to its own namespace, where the app does not read it). Pass skill_md inline (files as text, or { content, encoding: "base64" } for an image or other binary file; keep_files=true keeps the files the skill already holds that you do not send); omit skill_md to receive a presigned upload URL for a skill-directory ZIP. Scopes: user (default, your owner\'s registry), node (operator-only, node-wide library), workspace (organism_id + workspace_id required; membership-gated, always workspace-visible, goes with workspace export/templates). Republishing the same name bumps the version. Skills are a dedicated system, distinct from knowledge packages. When the node asks the owner before making something public, a user skill published as public keeps the level it had (owner when new) and the answer contains publish_request: tell the owner what waits and give them its approve_url.' + AI_PROVENANCE_TOOL_NOTE,
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Publish Skill', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'skills:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            skill_md: { type: 'string', description: 'SKILL.md content (frontmatter + body). Omit for presigned ZIP upload mode.' },
            files: { type: 'object', description: 'The skill\'s other files as relative path -> content: the text of a text file, or { "content": "<base64>", "encoding": "base64" } for an image or other binary file. Any path inside the skill folder (scripts/, references/, assets/, LICENSE.txt …).', zod: z.record(z.string(), z.union([documentText(), z.object({ content: documentText(), encoding: z.literal('base64') })])) },
            keep_files: { type: 'boolean', description: 'Keep every file the skill already holds that `files` does not name (default false: a republish holds exactly SKILL.md plus `files`). Use it to change SKILL.md alone.' },
            scope: { type: 'string', enum: ['user', 'node', 'workspace'], description: 'Registry scope (default user).' },
            visibility: { type: 'string', description: 'Registry visibility (node/user): owner, members, public, or organism:<organism id> (user scope only: the active members of one organisation your owner is a member of). Defaults: user->owner, node->members; a NEW user skill bound to an app (metadata.binding) -> public, because it is the app\'s guide for its users (the answer\'s visibility_default says so; pass owner to keep it to yourself), and owner when that app is unlisted with an access code or opens only to its owner. public = federated.', zod: z.union([z.enum(['owner', 'members', 'public']), organismAudienceInput]) },
            organism_id: { type: 'string', description: 'Workspace scope: the organism id.' },
            workspace_id: { type: 'string', description: 'Workspace scope: the workspace id.' },
            ...aiProvenanceCatalogInput,
        },
    },
    {
        name: 'aimeat_skill_list',
        description: 'Browse the skills registry without loading bodies (progressive disclosure — manifests only). view=library (default) returns everything you can load right now grouped by scope: the node-wide library, your owner\'s user registry, and the skills of every organism workspace your owner belongs to. view=linked shows the skill refs attached to an agent (default: yourself). view=mine lists only your owner\'s user-scope skills. view=workspace lists one workspace\'s skills (organism_id + workspace_id). Load a skill\'s actual content with aimeat_skill_get.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Browse Skills Registry', readOnlyHint: true },
        // The word GET /v1/skills asks for every view (auth/rest-scope-gate.ts).
        scope: 'memory:read',
        surfaces: ['appdev', 'agent', 'service', 'chat'],
        input: {
            view: { type: 'string', enum: ['library', 'linked', 'mine', 'workspace'], description: 'Which listing (default library).' },
            agent_name: { type: 'string', description: 'For view=linked: which same-owner agent (default yourself).' },
            organism_id: { type: 'string', description: 'For view=workspace: the organism id.' },
            workspace_id: { type: 'string', description: 'For view=workspace: the workspace id.' },
            binding: { type: 'string', description: 'Filter to skills bound to one app: app:{owner}/{filename}. Overrides view.' },
        },
    },
    {
        name: 'aimeat_skill_get',
        description: 'Resolve one skill from the registry: manifest (name, description, version, file index) plus the file bodies. Load in steps, as the Agent Skills standard does: body_only=true returns SKILL.md alone (the instructions), then path="references/x.md" returns the one file the instructions point at (FILE_NOT_FOUND when the skill has no such file); without either, every file comes back at once, and manifest_only=true returns no file at all. A file whose `files` entry says encoding "base64" comes back as base64 (an image, a font): decode it before writing it to disk. Address the skill by full ref (node:{name}, user:{owner}/{name}, ws:{org}/{ws}/{name}, optionally version-pinned with @{semver} — the registry retains the newest 10 snapshots) or by bare name (your own registry is searched first, then the node library). Access follows the skill\'s scope + visibility.',
        caller: 'agent', othersText: 'named',
        visibility: agentEverywhere,
        annotations: { title: 'Resolve Skill', readOnlyHint: true },
        surfaces: ['appdev', 'agent', 'service', 'chat'],
        input: {
            ref: { type: 'string', description: 'Full skill ref: node:{name}, user:{owner}/{name}, or ws:{org}/{ws}/{name}.' },
            name: { type: 'string', description: 'Bare skill name (own registry first, then node library). Ignored when ref is given.' },
            manifest_only: { type: 'boolean', description: 'Return only the manifest, no file bodies.' },
            body_only: { type: 'boolean', description: 'Return the manifest and SKILL.md alone, without the other files.' },
            path: { type: 'string', description: 'Return the manifest and this one file (a path from the manifest\'s files, such as references/forms.md).' },
        },
    },
    {
        name: 'aimeat_skill_link',
        description: 'Attach a skill to a same-owner agent by ref. Links store references, never copies — the agent\'s consumers (e.g. a crew runtime) resolve the ref to fresh content at load time via GET /v1/agents/{name}/skills or aimeat_skill_get. The ref must be readable by your owner (own skill, node-library skill, or another user\'s public skill). Idempotent per ref.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Link Skill to Agent', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            ref: { type: 'string', required: true, description: 'Skill ref to attach: node:{name} or user:{owner}/{name}.' },
            agent_name: { type: 'string', description: 'Which same-owner agent to attach to (default yourself).' },
        },
    },
    {
        name: 'aimeat_skill_unlink',
        description: 'Detach a skill ref from a same-owner agent (default: yourself). The skill itself stays in the registry; only the agent attachment is removed. Returns the remaining links.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Unlink Skill from Agent', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        scope: 'memory:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            ref: { type: 'string', required: true, description: 'Skill ref to detach.' },
            agent_name: { type: 'string', description: 'Which same-owner agent to detach from (default yourself).' },
        },
    },
    {
        name: 'aimeat_skill_update',
        description: 'Change who may read a skill without publishing it again: owner (you and your agents), members (every signed-in identity on this node) or public (readable from other nodes too, and listed in the public skill index). The registry version stays as it is and nothing is snapshotted. The kept older versions follow: a narrower level closes them all, a wider one opens again those that were read at it before, and `versions` in the answer names who reads each. Your owner\'s own user-scope skills; node scope is for operators. A workspace skill is always workspace-visible and is refused here. When the node asks the owner before making something public, public keeps the level the skill has and the answer contains publish_request: tell the owner what waits and give them its approve_url.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Change Skill Visibility', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'skills:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            name: { type: 'string', required: true, description: 'The skill name (the bare name from its frontmatter).' },
            visibility: { type: 'string', required: true, description: 'Who may read it from now on: owner, members, public, or organism:<organism id> (user scope only: the active members of one organisation your owner is a member of).', zod: z.union([z.enum(['owner', 'members', 'public']), organismAudienceInput]) },
            scope: { type: 'string', enum: ['user', 'node'], description: 'Which registry the skill is in (default user, your owner\'s own).' },
        },
    },
    {
        name: 'aimeat_skill_delete',
        description: 'Remove a skill from the registry, when the person tells you to: one of your owner\'s own user-scope skills (the default), a workspace skill of a workspace your owner may write (scope workspace with organism_id and workspace_id), or a node-scope skill when you act for an operator. The skill, its files and its kept versions are removed and it cannot be taken back; an agent or an app that still names it finds nothing. To hide a skill and keep it, use aimeat_skill_update with visibility owner. Call this when the person\'s request or your task covers the skill; otherwise name it and ask first.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Remove a Skill', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        // The word DELETE /v1/skills/:name asks.
        scope: 'skills:write',
        surfaces: ['appdev', 'agent', 'service'],
        input: {
            name: { type: 'string', required: true, description: 'The skill name (the bare name from its frontmatter).', zod: z.string().min(1).max(200) },
            scope: { type: 'string', enum: ['user', 'node', 'workspace'], description: 'Which registry the skill is in (default user, your owner\'s own).' },
            organism_id: { type: 'string', description: 'Workspace scope: the organism id.', zod: z.string().min(1).max(256) },
            workspace_id: { type: 'string', description: 'Workspace scope: the workspace id.', zod: z.string().min(1).max(256) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
