/**
 * @file core.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Core MCP tool and resource registrations. Contains all 18 tools and 3 resources
 *   that are registered on each MCP server session. Extracted from the monolithic mcp.ts to
 *   allow modular expansion of the tool set.
 * @structure
 *   - registerCoreTools() — registers all tools and resources on an McpServer instance
 * @usage
 *   import { registerCoreTools } from './core.js';
 *   registerCoreTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, scopes, peers, caller);
 * @version-history
 *   2027-01-02 — aimeat_memory_write takes visibility `workspace` with `workspace_refs` (Core DATA-06).
 *   2026-12-28 — The content risk marks of an app's words are imported from services/content/app-words-risk.ts.
 *   2026-12-28 — aimeat_memory_read and aimeat_discover state an unknown writer for a record an incoming webhook
 *     wrote, so the others' text notice marks it (security review portion 87).
 *   2026-12-27 — aimeat_memory_write has the tag limit of the REST write (utils/memory-tags.ts).
 *   2026-12-27 — aimeat_discover gives an `app` entry of another account its content_risk.
 *   2026-12-26 — Who sees an action and a hidden agent is asked of one function each (seesAction, agentAddressHidden).
 *   2026-12-25 — aimeat_agent_profile answers an unlisted agent hidden from the caller as a missing one
 *     (visibility.hide_unlisted_agents; consumer accounts phase 1, row 7).
 *   2026-12-25 — aimeat_catalogue_search lists the caller's own private actions (services/cortex/action-reach.ts).
 *   2026-12-24 — aimeat_memory_read and aimeat_memory_list with owner_scope by an operator service's agent
 *     are one line on the person's feed (services/operator-services/read-log.ts; security review, item 49.5).
 *   2026-12-24 — aimeat_discover takes `uses`: only datasets whose licence gives them (content reuse).
 *   2026-12-23 — aimeat_memory_read gives the provenance record of the caller's own account whole on a node
 *     that serves a short one to others, as GET /v1/memory/:key does (security review portion 38, C6).
 *   2026-12-23 — aimeat_discover takes scope "all" (own, shared and public in one answer).
 *   2026-12-22 — aimeat_memory_read and aimeat_discover read with the session's permissions, so a notice
 *     of a direct message is whole for an agent that may read the owner's messages (security review
 *     portion 32, F-70a23f8c4b).
 *   2026-12-17 — registerAdminUsageWatchTools: aimeat_admin_usage_watch and aimeat_admin_usage_watch_decide.
 *   2026-12-16 — aimeat_agents_list maps its rows with services/agent/list-view.ts agentListRows, the one
 *     mapping GET /v1/agents uses (security review portion 18, remark 11). Its fields and values are
 *     unchanged.
 *   2026-12-15 — aimeat_memory_write with a value passes the writer what POST /v1/memory passes: the peers
 *     for replication, and the agent and its owner for the account's activation (portion 15 coherence C1).
 *     aimeat_agents_list reads an agent's permissions now from effectiveScopesOf (services/sso-record/marks.ts,
 *     remark 11), with no change in behaviour.
 *   2026-12-15 — aimeat_memory_read of a same-owner record only its visibility hides answers
 *     READ_AS_OWNER_REQUIRED with memory:read-as-owner and the allow address, not "Memory not found";
 *     aimeat_memory_list with owner_scope says how many records it left out and why (seventh chat walk:
 *     an agent could not read back the owner_scope record it had just written).
 *   2026-12-15 — aimeat_action_execute always answers the work item held here: work from an agent of another
 *     server names that server (provider_server, route, network); the `forwarded` answer is gone (federation phase 5.3).
 *   2026-12-15 — aimeat_memory_write with `patch` passes ai_provenance and ai_provenance_id for the merged value.
 *   2026-12-13 — aimeat_memory_write's owner_scope refusal hands the address where the person allows
 *     memory:write-as-owner with one press (services/record/write-target.ts resolveMcpWriteTarget, baseUrl).
 *   2026-12-13 — aimeat_memory_write answers `written: false` with the grouped publish request when the
 *     record is public already and its new content waits for the owner, and aimeat_memory_read answers
 *     `pending_publish_request` to the agent whose change waits (services/publish-requests/public-update.ts).
 *   2026-12-05 — aimeat_agents_list carries managed_by, as GET /v1/agents does (services/sso-record/marks.ts).
 *   2026-11-26 — aimeat_agents_list carries set_by_operator, as GET /v1/agents does (services/operator-services-record/marks.ts).
 *   2026-11-21 — aimeat_memory_read gives the risk read the record's provenance id, so its writer decides
 *     whether the words are checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — aimeat_memory_read carries content_risk (and content_risk_warning) beside the value, and
 *     withholds a value held from this reader (services/content/risk-read.ts).
 *   2026-11-20 — aimeat_memory_read records the open for the value signals (services/value/signal-buffer.ts).
 *   2026-11-14 — aimeat_agent_profile reads through agentProfileNow (services/agent/profile-read.ts), as
 *     GET /v1/agents/:gaii does: the trust score is computed now and stored, not the stored one (unit 2b, B4).
 *   2026-11-14 — aimeat_wallet_balance reads the owner's wallet through walletStanding
 *     (services/wallet/wallet-standing.ts), as GET /v1/wallet does: the escrow is the account's, its
 *     person's and every agent's work, not the calling agent's alone (unit 2b, B3).
 *   2026-11-13 — aimeat_agents_list reads the roster through services/agent/owner-roster.ts, the gate,
 *     the read and the run-mode filter GET /v1/agents calls (structure programme 2026-11, unit 2b).
 *   2026-11-13 — SECURITY: aimeat_discover decides with the session's permissions, built by
 *     services/discovery/internal/caller.ts as GET /v1/discover builds them, not with the agent record's list
 *     (structure programme 2026-11, unit 7).
 *   2026-11-13 — aimeat_memory_list passes archived to the listing GET /v1/memory reads (unit 3b).
 *   2026-11-13 — aimeat_agents_list filters by run_mode, as GET /v1/agents does (unit 3b).
 *   2026-11-13 — aimeat_action_execute hands callback_url to createWorkItem, as POST /v1/work/request
 *     does (structure programme 2026-11, unit 3b).
 *   2026-11-10 — aimeat_memory_list takes `cursor`: one page in key order after it, read in SQL batches
 *     through the same filters (services/memory-query.ts listMemoryMetaPage), with next_cursor.
 *   2026-11-09 — aimeat_memory_read and aimeat_memory_list with owner_scope show an agent its owner's
 *     record kept at organism:<id> when that organism admits the agent (ownerScopeViewAdmitting).
 *   2026-11-09 — aimeat_memory_write without `tags` keeps the record's tags; `[]` clears them.
 *   2026-11-09 — aimeat_memory_history is registered from core-memory-history.ts; aimeat_memory_write
 *     with `patch` runs services/memory-patch through core-memory-patch.ts.
 *   2026-11-01 — aimeat_discover takes type `dataset` (DISCOVERY_TYPES, the list the REST route reads) and
 *     hands the session's caller to the data package audience rule (plan doc-mvwxcas3dom3, D1.1).
 *   2026-10-25 — aimeat_discover with scope 'shared' needs organism:read, as aimeat_workspace_read
 *     does; without it the tool answers SCOPE_DENIED naming the word (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — The three work tools moved to mcp/core-work.ts (pure extraction, max-file-lines).
 *   2026-10-20 — SECURITY: aimeat_memory_read and aimeat_memory_list with owner_scope ask the organism read rule (organismReadableRecords), and aimeat_discover hands it the session's caller (organismCaller) for its own scope; an agent a 'listed' organism does not admit read its records here (secaudit 2026-10, v57).
 *   2026-10-19 — aimeat_agent_profile and aimeat_agents_list carry `avatar` (and the profile `avatar_problem`), as GET /v1/agents/:gaii and GET /v1/agents do (services/agent-avatar.ts).
 *   2026-10-18 — aimeat_agents_list answers `invites_people` per agent, as GET /v1/agents does (services/agent-invites.ts).
 *   2026-10-18 — aimeat_memory_write without a visibility takes visibility.memory_default (plan V5.1).
 *   2026-10-18 — aimeat_memory_write asks the publish gate: a public write without publish:public is
 *     stored at the level it had and answers with `publish_request` (plan doc-mvcn6c7e4e5q, V4.4).
 *   2026-10-16 — aimeat_action_execute says, on PEER_REFUSED, which node refused the work, the HTTP status it answered and its own answer (workErrorText), since the MCP result carries no details (decision 2026-10-16).
 *   2026-10-16 — aimeat_memory_list reads through listMemoryMetaFor (services/memory-query.ts), the
 *     listing GET /v1/memory uses: with owner_scope one query over the owner, every agent and every
 *     ecosystem app, one row per key. It looped over the agents by hand, left the ecosystem apps out
 *     and listed a key the owner and an agent both held twice (QA audit D2-06).
 *   2026-10-15 — aimeat_memory_read and aimeat_memory_list with owner_scope: without memory:read-as-owner
 *     only records whose visibility admits a same-owner reader (feature-list audit #42).
 *   2026-10-15 — aimeat_agents_list answers `refusals: null` and `refusals_unreadable: true` on every
 *     row when the refusal notes cannot be read, the same field GET /v1/agents answers (feature-list
 *     audit #30).
 *   2026-10-11 — aimeat_catalogue_search answers `pricing.toll_morsels` (the pacing amount, with the
 *     deprecated `base_morsels` mirror) and aimeat_work_request's `cost` carries `toll`, as REST does.
 *   2026-10-11 — aimeat_agents_list rows carry `stopped`, `stopped_at` and `stopped_by`.
 *   2026-10-08 — The storage tools receive the session's scopes, for a declared ai_provenance.
 *   2026-10-08 — aimeat_work_deliver answers with the output's provenance record (aiprov D8).
 *   2026-10-08 — aimeat_memory_list names each item's ai_provenance_id (aiprov E14).
 *   2026-10-06 — aimeat_memory_write registers the catalog's schema, which now carries its bounds
 *     (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.33.0 — 2026-10-02 — aimeat_agents_list carries task_start, task_start_effective and
 *     task_start_held_by, like GET /v1/agents.
 *   v1.32.0 — 2026-09-30 — registerAdminNodeUpdateTools: is a newer AIMEAT on npm, and the update prompt.
 *   v1.31.0 — 2026-09-30 — aimeat_agents_list carries default_scopes, refusals and scope_request, as
 *     GET /v1/agents does (services/agent-refusals.ts).
 *   v1.30.0 — 2026-09-29 — aimeat_memory_read carries classification_warning for a warning-classified value (TARGET-082 V4).
 *   v1.29.0 — 2026-09-29 — aimeat_memory_read, aimeat_memory_list and aimeat_discover pass the
 *     classification reader (TARGET-082); values through presentMemory. The memory and storage resource templates moved
 *     to mcp/core-resources.ts unchanged but for the same reader (max-file-lines).
 *   v1.28.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.28.0 — 2026-09-24 — The eight admin registrations receive the session's scopes, so each
 *     operator tool asks the operator:admin word at call time as well as the account (audit A8-1).
 *   v1.27.0 — 2026-09-16 — aimeat_memory_read shows a credential record redacted (shownMemoryValue).
 *   v1.26.0 — 2026-09-13 — aimeat_memory_write renders the shared write's UNDECLARED_SPACE refusal
 *     (`{ error, message, namespace, declared_spaces, how_to_fix }`, isError) where it used to carry
 *     the same case as a warning on a stored record: the developer's decision for every door.
 *   v1.25.0 — 2026-09-13 — aimeat_memory_write answers `warnings` from the shared write, and its
 *     SHADOWED_BY_OWNER_COPY fields take their words from there. The shadowing check ran only on the
 *     agent's first write of a key, so the warning went quiet once the owner had saved the same key.
 *   v1.24.0 — 2026-09-12 — registerAdminFederationTools: where this node stands with its peers and
 *     what is waiting on a person. The federation surface had doors for peers, settlements and
 *     genesis peering, and nothing at all for the operator's own view of it.
 *   v1.23.0 — 2026-09-12 — registerAdminKnowledgeTools: the operator's whole knowledge collection,
 *     its shape and its review trail. aimeat_knowledge_list is the catalogue — what a caller may
 *     read — so an operator asking their AI what is on the node got a subset and no way to tell.
 *   v1.22.0 — 2026-09-12 — registerAdminStatisticsTools: the counters, their day tallies and the
 *     live gauges, which no MCP tool could read. aimeat_admin_stats answers a different question
 *     (agents, actions, boards, morsels) and keeps it.
 *   v1.21.0 — 2026-09-12 — registerAdminHooksTools: the Hooks page in one read and the bind write,
 *     through the same service the HTTP doors call. Hooks had no MCP door at all.
 *   v1.20.0 — 2026-09-08 — registerAdminCorsTools: the CORS page in one read and the one write it
 *     has, through the same service the HTTP doors call.
 *   v1.19.0 — 2026-09-05 — registerAdminSecurityTools: the Security page in one read and the
 *     incident action, through the same services the HTTP doors call.
 *   v1.18.0 — 2026-08-30 — aimeat_board_read leaves out a post flags have hidden, through the same
 *     services/board-moderation.ts the HTTP listing uses.
 *   v1.17.0 — 2026-08-11 — aimeat_work_accept and aimeat_work_deliver call services/work-lifecycle.ts,
 *     the same functions POST /v1/work/:tc/accept and /deliver call. Accepting over MCP skipped the
 *     work→task bridge, so the agent had no task to work from; delivering over MCP skipped the
 *     requester's callback webhook and both extension hooks, so the requester was told about an HTTP
 *     delivery and not about this one.
 *   v1.16.0 — 2026-08-11 — aimeat_action_execute calls routes/work.ts createWorkItem, the same
 *     function POST /v1/work/request calls. It was a second, thinner implementation: no provider
 *     resolution (so cross-node work held escrow here while the provider's node heard nothing),
 *     no visiting-tier peer policy, no pending-queue ceiling.
 *   v1.13.0 — 2026-08-10 — aimeat_memory_write calls services/memory-write.ts. It had the same
 *     defect fixed inside it three separate times — schema locks, the write target, the provenance
 *     stamp — because it reimplemented what POST /v1/memory does instead of calling it.
 *   v1.0.0 — 2026-03-20 — Extracted from src/routes/mcp.ts (pure refactor, no logic changes)
 *   v1.1.0 -- 2026-05-28 -- Add memory tags and owner-scope listing support
 *   v1.2.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.3.0 -- 2026-05-30 -- MCP audit Phase 1: descriptions read from canonical catalog via
 *     descriptionFor(); read-heavy tools accept response_format ('concise'|'detailed') shaped by
 *     shapeResponse(). Returns standardised via jsonContent().
 *   v1.4.0 -- 2026-05-30 -- MCP audit Phase 2 (F3): aimeat_memory_list gains a limit param with a
 *     default + hard cap, and owner_scope aggregation stops at the cap (was unbounded).
 *   v1.5.0 -- 2026-05-30 -- MCP audit Phase 2 (F11): aimeat_storage_download returns a handle
 *     (resource_link + presigned download_url) instead of base64; inline=true only for small text.
 *   v1.6.0 -- 2026-05-30 -- MCP audit Phase 4 (F4): migrate core read tools (memory_read/list,
 *     wallet_balance, work_inbox, agents_list, agent_profile) to registerTool() with outputSchema +
 *     structuredContent (via structuredResult), keeping text content for back-compat.
 *   v1.7.0 -- 2026-05-30 -- F10 drift reconciliation: aimeat_memory_write gains ttl_hours (was hardcoded
 *     null) so both surfaces support group_id + ttl_hours.
 *   v1.8.0 -- 2026-06-10 -- aimeat_memory_write enforces schema locks (validateMemoryWrite) like the
 *     REST POST /v1/memory path — the MCP tool was a validation bypass: any agent could write past
 *     strict record schemas and the manifest-format schema (found while verifying the workspace
 *     backing gate: a knowledge-backed manifest sailed through MCP while REST returned 422).
 *   v1.9.0 -- 2026-07-11 -- aimeat_storage_upload inline result carries owner_gaii + embed_url/
 *     embed_markdown so an agent embeds images with the /v1/pub form, not a raw /v1/storage path.
 *   v1.9.1 -- 2026-07-13 -- Extracted the operator-only admin tools (15-18) to ./core-admin.ts
 *     (max-file-lines); registration order preserved (called last). No behavior change.
 *   v1.10.0 -- 2026-07-26 -- Namespace legibility. Memory is keyed by the WRITER, and the tools hid
 *     that: memory_read answered a bare "Memory not found" for a key an APP had saved under the
 *     owner's GHII, memory_list dropped every value without saying so, and memory_write silently
 *     accepted a write that owner-scope reads would then shadow. All three read as "the platform
 *     cannot share this data" and cost real redesign time. Now: memory_read looks once across the
 *     owner scope ON THE MISS PATH ONLY and returns NOT_IN_YOUR_NAMESPACE naming the holder, the
 *     owner_scope read path and the app-grant route for writes; memory_list discloses
 *     values_omitted + how to read one; memory_write returns SHADOWED_BY_OWNER_COPY when the
 *     owner already holds the key. Covered by test/e2e-memory-namespaces.ts.
 *   v1.11.0 -- 2026-07-26 -- Storage tools moved to ./core-storage.ts, where aimeat_storage_download
 *     now reads by REFERENCE (new `owner` param, or an
 *     "owner@node/key" key) through services/file-refs/file-refs.ts, so an agent can open a file its OWNER
 *     uploaded or one that arrived as a DM/task attachment. It previously looked only in the caller's
 *     own namespace and answered a bare "File not found" — the file was reachable by policy the whole
 *     time (visibility:'owner' / a consent grant), only the lookup was namespaced. Denials now name
 *     the fix. Covered by test/e2e-agent-file-handoff.ts.
 *   v1.12.0 -- 2026-07-29 -- aimeat_memory_write emits the SSE `memory` domain. It was the one write
 *     surface that did not: the 24 REST paths in routes/memory/ emit, and so does every other MCP
 *     surface here (agents, scheduler, organisms, commerce, operator-config), but a write made over
 *     MCP reached storage and no live consumer heard about it. Measured on production against one
 *     open, healthy SSE stream: five writes through POST /v1/memory produced five
 *     {"domains":["memory"]} frames; three through this tool produced none. That is the difference
 *     between an app that fills in while an agent works and one that needs the human to reload.
 *   v1.13.0 -- 2026-08-01 -- TARGET-058 Phase 4. aimeat_memory_write and aimeat_board_post accept an
 *     `ai_provenance` declaration (and `ai_provenance_id`) and go through provenanceForWrite(), the
 *     same one decision function the REST paths use; aimeat_memory_read returns the record on the
 *     result. Both write tools reached storage DIRECTLY before this, so an agent writing over MCP
 *     left content with no provenance at all while the identical write over REST /v1/memory was
 *     stamped — the MCP hop was exactly where the information was being lost.
 *   v1.14.0 -- 2026-08-08 -- owner_scope on aimeat_memory_read and aimeat_memory_write, behind
 *     memory:write-as-owner, decided by the same routes/memory/owner-target.ts the REST path uses.
 *     The write result reports the namespace the record LANDED in rather than the caller: verified
 *     against production, a delegated write succeeded into the owner's GHII while answering with the
 *     agent's — for a call whose whole subject is which namespace was written, the one field that
 *     mattered was the one that was wrong.
 *   v1.15.0 -- 2026-08-09 -- expected_version on aimeat_memory_write. The optimistic lock the REST
 *     key route enforces was unreachable from MCP, so an agent's write was last-write-wins against
 *     a person editing the same record. Optional. Reasoning: mcp/memory-version-lock.ts.
 */

import { recordValueRead } from '../services/value/signal-buffer.js';
import { noteServiceRead } from '../services/operator-services/read-log.js';
import { McpServer } from '@modelcontextprotocol/server';
import { registerMemoryBinTools } from './core-memory-bin.js';
import { registerMemoryHistoryTool } from './core-memory-history.js';
import { patchFromWriteTool } from './core-memory-patch.js';
import { normalizeWorkspaceRefs } from '../utils/workspace-ref.js';
import { workspaceWithoutLevelRefusal } from '../storage/memory-sharing.js';
import { memoryWriteMode } from '../utils/memory-write-mode.js';
import { toolError } from './tool-error.js';
import { registerCoreBoardTools } from './core-boards.js';
import { registerCoreWorkTools } from './core-work.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { parseGAII, localAccountName, ownerGhiiOf } from '../utils/gaii.js';
import { seesAction } from '../services/cortex/action-reach.js';
import { readOwnerAgentAccessOrMarker } from '../services/agent-record/refusals.js';
import type { ResourceChangeEvent } from '../services/resource-events.js';
import { resourceEvents } from '../services/resource-events.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor, shapeResponse, jsonContent, structuredResult } from '../tool-catalog/shape.js';
import { walletStanding } from '../services/wallet/wallet-standing.js';
import { agentProfileNow } from '../services/agent/profile-read.js';
import { agentAddressHidden } from '../services/known/agent.js';
import { readUses, unknownUsesText } from '../services/datapackage/reuse-terms.js';
import { discoveredAppWords } from '../services/app/listing-risk.js';
import { appRowsForReader } from '../services/content/app-words-risk.js';
import { buildDiscoveryRegistry, runDiscovery, computeFacets, leftOutOf, discoveryCaller, DISCOVERY_TYPES, type DiscoveryRequest, type DiscoveryType } from '../services/discovery/index.js';
import { getAgentSkillLinks } from '../services/skill/agent-links.js';
import { getOwnerScopeMemory } from '../services/owner-scope/memory.js';
import { notInYourNamespace, OWNER_SCOPE_LIST_NOTE } from './memory-namespace-hints.js';
import { readsAsOwner, ownerScopeViewAdmitting, hiddenOwnerRecordRefusal, readAsOwnerOmitted, hiddenAsOwnerRows, hiddenUpToCursor } from '../services/owner-scope/scope-read.js';
import { organismReadableRecords } from '../services/place/namespace-access.js';
import { listMemoryMetaFor, listMemoryMetaPage } from '../services/memory/query.js';
import { scopeIsCovered } from '../utils/scope-coverage.js';
import { scopeDeniedText } from './scope-denied-answer.js';
import { walletBalanceOutput, memoryEntryOutput, memoryListOutput, agentsListOutput, agentProfileOutput } from '../tool-catalog/output-schemas.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { writeProvenanceEcho, readProvenance } from '../services/ai/provenance-result.js';
import { registerCoreAdminTools } from './core-admin.js';
import { registerAdminSsoTools } from './admin-sso.js';
import { registerAdminSecurityTools } from './admin-security.js';
import { registerAdminUsageWatchTools } from './admin-usage-watch.js';
import { registerAdminCorsTools } from './admin-cors.js';
import { registerAdminHooksTools } from './admin-hooks.js';
import { registerAdminStatisticsTools } from './admin-statistics.js';
import { registerAdminKnowledgeTools } from './admin-knowledge.js';
import { registerAdminFederationTools } from './admin-federation.js';
import { registerAdminNodeUpdateTools } from './admin-node-update.js';
import { registerCoreStorageTools } from './core-storage.js';
import { registerCoreDataPackageTools } from './core-datapackage.js';
import { logger } from '../utils/logger.js';
import { resolveMcpWriteTarget } from '../services/record/write-target.js';
import { versionConflict } from './memory-version-lock.js';
import { writeMemoryRecord } from '../services/memory/write.js';
import { presentMemory, classificationWarningOf } from '../services/classification/present-memory.js';
import { pendingPublishRequestFor } from '../services/publish-requests/public-update.js';
import { readerForAgent } from '../services/classification/reader.js';
import { memoryTarget } from '../services/classification/labels.js';
import { registerCoreResources } from './core-resources.js';
import { createWorkItem, workErrorText } from '../services/work/create-work-item.js';
// Imported, not restated. The route ENFORCES this cap and this surface only announces it; the two
// disagreeing is how a published number becomes a promise nobody keeps.
import { MEMORY_LIST_MAX_LIMIT } from '../models/tool-input-vocabulary.js';
import type { PeerInfo } from '../services/federation.js';
import { agentListRows } from '../services/agent/list-view.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { withReceiverRecords } from './others-text-writers.js';
import type { CallerContext } from '../services/caller-context.js';
import { ownerRoster } from '../services/agent/owner-roster.js';
import { presentWorkCost } from '../services/morsel/morsel.js';
import { workServerFields } from '../services/work/work-server.js';
import { presentActionPricing } from '../services/catalogue/action-pacing.js';
import { memoryVisibilityDefault } from '../services/content-defaults.js';
import { avatarView } from '../services/agent/avatar.js';
import { riskForRead } from '../services/content/risk-read.js';
import { contentRiskTextOf } from '../services/content/risk-intake.js';

// F3: bound aimeat_memory_list so a default (and especially owner_scope) call cannot return an
// unbounded payload. jsonContent() is the universal char-budget backstop; these caps stop the
// aggregation earlier and give the agent an actionable "narrow your query" signal.
const MEMORY_LIST_DEFAULT_LIMIT = 200;

export function registerCoreTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    emitResourceListChanged: (agentGaii: string) => void,
    /** This session's granted scopes. Needed by the owner_scope write gate; empty = no delegation. */
    sessionScopes: string[] = [],
    /** Known peers, for the provider resolution createWorkItem does on a cross-node commission. */
    peers: Map<string, PeerInfo> = new Map(),
    /** The session's caller (services/caller-context.ts), for the memory write, the bin and the board post. */
    caller: () => CallerContext,
): void {
    const agentGaii = getAgentGaii();

    // ── MCP Resources ──
    // The memory and storage templates (mcp/core-resources.ts, moved under the line ceiling).
    registerCoreResources(mcp, storage, config, agentGaii);

    // Resource: wallet balance (static URI)
    mcp.registerResource(
        'agent-wallet',
        `aimeat://wallet/${encodeURIComponent(agentGaii)}`,
        { mimeType: 'application/json', description: 'The morsel balance this agent draws on: its owner\'s pacing, not money' },
        async (uri) => {
            const agent = await storage.getAgent(agentGaii);
            if (!agent) return { contents: [{ uri: uri.toString(), text: '{}' }] };
            const ghii = await storage.getGHIIByOwner(agent.owner);
            const balance = ghii?.morselBalance ?? 0;
            return { contents: [{ uri: uri.toString(), text: JSON.stringify({ balance }), mimeType: 'application/json' }] };
        },
    );

    // ── Resource change listener ──
    // Forward resource:updated events to this session's SSE stream
    const onResourceUpdated = (evt: ResourceChangeEvent) => {
        if (evt.agentGaii === agentGaii) {
            mcp.server.sendResourceUpdated({ uri: evt.uri }).catch(err => { logger.warn('onResourceUpdated: continuing after a suppressed failure', { error: String(err) }); });
        }
    };
    const onResourceListChanged = (evt: { agentGaii: string }) => {
        if (evt.agentGaii === agentGaii) {
            mcp.server.sendResourceListChanged().catch(err => { logger.warn('onResourceListChanged: continuing after a suppressed failure', { error: String(err) }); });
        }
    };
    // The owner changed what this agent may do, so the tool list it holds is stale. A client that
    // honours the notification re-reads it and the person changes nothing by hand; one that ignores
    // it is exactly where it was. Suppressed failure is right here for the same reason as above: a
    // session that has gone away must not turn a permission change into an error.
    const onToolListChanged = (evt: { agentGaii: string }) => {
        if (evt.agentGaii === agentGaii) {
            mcp.server.sendToolListChanged().catch(err => { logger.warn('onToolListChanged: continuing after a suppressed failure', { error: String(err) }); });
        }
    };
    resourceEvents.on('resource:updated', onResourceUpdated);
    resourceEvents.on('resource:listChanged', onResourceListChanged);
    resourceEvents.on('tool:listChanged', onToolListChanged);

    // Clean up listeners when the MCP server closes
    mcp.server.onclose = () => {
        resourceEvents.off('resource:updated', onResourceUpdated);
        resourceEvents.off('resource:listChanged', onResourceListChanged);
        resourceEvents.off('tool:listChanged', onToolListChanged);
    };

    // ── Tool 1: aimeat_catalogue_search ──
    mcp.registerTool(
        'aimeat_catalogue_search',
        {
            description: descriptionFor('aimeat_catalogue_search'),
            inputSchema: zodShapeFor('aimeat_catalogue_search'),
            annotations: annotationsFor('aimeat_catalogue_search'),
        },
        async ({ search, category, response_format }) => {
            const actions = (await storage.listActions({ search, category, includePrivate: true }))
                .filter(a => seesAction(caller(), a));
            const payload = actions.map(a => ({
                action_id: a.id,
                provider_gaii: a.providerGaii,
                display_name: a.displayName,
                description: a.description,
                category: a.category,
                pricing: presentActionPricing(a.pricing),
                tags: a.tags,
            }));
            return jsonContent(shapeResponse('aimeat_catalogue_search', response_format, payload));
        },
    );

    // ── Tool 1b: aimeat_discover (master directory) ──
    // Domain-agnostic discovery across every content type via the shared source registry. The agent
    // is the caller; its full-owner-set view is gated by the agent's own read-scopes (design §11.3).
    const discoveryRegistry = buildDiscoveryRegistry(storage, config);
    const VALID_DISCOVER_TYPES = new Set<DiscoveryType>(DISCOVERY_TYPES);
    const discoverCsv = (v: string | undefined): string[] =>
        typeof v === 'string' ? v.split(',').map(s => s.trim()).filter(Boolean) : [];
    mcp.registerTool(
        'aimeat_discover',
        {
            description: descriptionFor('aimeat_discover'),
            inputSchema: zodShapeFor('aimeat_discover'),
            annotations: annotationsFor('aimeat_discover'),
        },
        async ({ mode, q, type, tags, segment, scope, uses, limit, response_format }) => {
            // The shared scope returns organism workspace content, which aimeat_workspace_read and
            // aimeat_organism_search read only with organism:read: the same word here
            // (secaudit2026oct22, discover-shared-scope-skips-organism-read).
            if (scope === 'shared' && !scopeIsCovered(sessionScopes, 'organism:read')) {
                return { content: [{ type: 'text' as const, text: scopeDeniedText('aimeat_discover', ['organism:read'], { baseUrl: config.baseUrl, agentGaii }) }], isError: true as const };
            }
            const wantedUses = readUses(uses);
            if (wantedUses.unknown.length) return toolError('INVALID_INPUT', unknownUsesText(wantedUses.unknown));
            const types = discoverCsv(type).filter((t): t is DiscoveryType => VALID_DISCOVER_TYPES.has(t as DiscoveryType));
            const lim = typeof limit === 'number' && limit > 0 ? Math.min(limit, 100) : 20;
            const ctx = {
                // The session's caller with the session's permissions, built where GET /v1/discover
                // builds it (services/discovery/internal/caller.ts); never the agent record's longer list
                // (structure programme 2026-11, unit 7).
                caller: discoveryCaller(caller()),
                organismCaller: caller(),   // the organism read rule on the own scope (secaudit 2026-10, v57 shape)
                readerAuth: caller().auth,  // the data package audience rule (sources/dataset-source.ts)
                scope: (scope ?? 'own') as DiscoveryRequest['scope'],
                withShared: scopeIsCovered(sessionScopes, 'organism:read'),   // scope "all" (run.ts)
                reader: readerForAgent({ storage, config }, agentGaii, caller().scopes),
                filters: {
                    q: q?.trim() || undefined,
                    types: types.length ? types : undefined,
                    tags: discoverCsv(tags).length ? discoverCsv(tags) : undefined,
                    segments: discoverCsv(segment).length ? discoverCsv(segment) : undefined,
                    uses: wantedUses.uses,
                    limit: lim,
                },
                nodeId: config.nodeId,
            };
            const entries = await runDiscovery(discoveryRegistry, ctx);
            if (mode === 'map') {
                return jsonContent({ scope: ctx.scope, ...leftOutOf(ctx), total: entries.length, ...computeFacets(entries) });
            }
            const marked = await appRowsForReader({ storage, config }, caller(), entries.slice(0, lim), discoveredAppWords);
            const payload = { ...marked.warning, entries: marked.rows, total: entries.length, scope: ctx.scope, ...leftOutOf(ctx), facets: computeFacets(entries) };
            return withReceiverRecords(jsonContent(shapeResponse('aimeat_discover', response_format, payload)), marked.rows);
        },
    );

    // ── Tool 2: aimeat_agent_profile ──
    mcp.registerTool(
        'aimeat_agent_profile',
        { description: descriptionFor('aimeat_agent_profile'), inputSchema: zodShapeFor('aimeat_agent_profile'), outputSchema: agentProfileOutput, annotations: annotationsFor('aimeat_agent_profile') },
        async ({ gaii }) => {
            // The agent, its trust score computed now and stored, and its avatar: the read GET
            // /v1/agents/:gaii makes (services/agent/profile-read.ts).
            // An unlisted agent hidden from this caller is not found either (services/known/agent.ts).
            const hidden = await agentAddressHidden(storage, config, gaii, { principal: agentGaii, auth: caller().auth });
            const profile = hidden ? null : await agentProfileNow(storage, gaii);
            if (!profile) return { content: [{ type: 'text' as const, text: 'Agent not found' }], isError: true };
            const { agent, avatar } = profile;
            // Linked skills (registry refs) — only exposed for same-owner agents.
            let skills: Array<{ ref: string; name: string; description: string }> = [];
            const callerOwner = localAccountName(agentGaii);
            if (callerOwner && agent.owner === callerOwner) {
                const links = await getAgentSkillLinks(storage, config, agent.owner, agent.name);
                skills = links.map(l => ({ ref: l.ref, name: l.name, description: l.description }));
            }
            return structuredResult('aimeat_agent_profile', undefined, {
                gaii: agent.gaii,
                display_name: agent.displayName,
                avatar: avatarView(agent.gaii, avatar.record),
                ...(avatar.parsed && !avatar.parsed.ok ? { avatar_problem: avatar.parsed.problem } : {}),
                description: agent.description,
                capabilities: agent.capabilities,
                trust_score: agent.trustScore,
                created_at: agent.createdAt,
                skills,
            });
        },
    );

    // ── Tool 2b: aimeat_agents_list ──
    // Lists the calling owner's agents. Used by Claude Desktop and other
    // owner-scoped MCP clients to discover who they can delegate to via
    // aimeat_task_create. Mirrors the REST endpoint GET /v1/agents.
    mcp.registerTool(
        'aimeat_agents_list',
        { description: descriptionFor('aimeat_agents_list'), inputSchema: zodShapeFor('aimeat_agents_list'), outputSchema: agentsListOutput, annotations: annotationsFor('aimeat_agents_list') },
        async ({ run_mode }) => {
            const parsed = parseGAII(agentGaii);
            if (!parsed) {
                return { content: [{ type: 'text' as const, text: 'Could not resolve caller identity' }], isError: true };
            }
            // Who may list, the read and the run-mode filter (an unknown value lists nothing) are
            // services/agent/owner-roster.ts, which GET /v1/agents calls too. The session is an agent,
            // so the app refusal there never applies here.
            const roster = await ownerRoster(storage, caller().auth, run_mode);
            if (!roster.ok) return { content: [{ type: 'text' as const, text: 'Access denied' }], isError: true };
            const agents = roster.agents;
            // The same two fields GET /v1/agents gives the owner and the owner's agents.
            const access = await readOwnerAgentAccessOrMarker(storage, ownerGhiiOf(agentGaii), 'aimeat_agents_list');
            // The row GET /v1/agents gives too, mapped in one place (services/agent/list-view.ts).
            const rowOf = await agentListRows({ storage, config }, localAccountName(agentGaii), agents, { access, where: 'aimeat_agents_list' });
            return structuredResult('aimeat_agents_list', undefined, { agents: agents.map(rowOf) });
        },
    );

    // ── Tool 3: aimeat_memory_read ──
    mcp.registerTool(
        'aimeat_memory_read',
        { description: descriptionFor('aimeat_memory_read'), inputSchema: zodShapeFor('aimeat_memory_read'), outputSchema: memoryEntryOutput, annotations: annotationsFor('aimeat_memory_read') },
        async ({ key, owner_scope, response_format }) => {
            // Own namespace first, so a caller that holds its own copy is unaffected by the opt-in.
            const parsedRead = parseGAII(agentGaii);
            const reader = readerForAgent({ storage, config }, agentGaii, caller().scopes);
            let stored = await storage.getMemory(agentGaii, key);
            let asOwner = false;
            if (!stored && owner_scope && parsedRead) {
                stored = await getOwnerScopeMemory(storage, config.nodeId, localAccountName(agentGaii), key);
                // Without memory:read-as-owner only what visibility admits a same-owner reader (audit #42).
                // A record kept at organism:<id> passes when that organism admits this agent.
                asOwner = !!stored && readsAsOwner(caller());
                if (stored && !(await ownerScopeViewAdmitting(storage, [stored], agentGaii, asOwner, caller().visitor, 'caller')).length) stored = null;
            }
            // The organism rule GET /v1/memory/:key applies, on both branches (secaudit 2026-10, v57).
            if (stored && !(await organismReadableRecords({ storage, config }, caller(), [stored])).length) stored = null;
            // The one presentation of a memory value (classification reader + credential mask). A
            // record this agent may not see answers as an absent one, on the hint below as well.
            const record = stored ? await presentMemory(reader, stored) : null;
            if (!record) {
                // Memory is keyed by the WRITER, so a key an APP saved lives under the owner's GHII
                // and a sibling agent's key lives under its GAII. A bare "Memory not found" here has
                // repeatedly been read as "the platform cannot share this data" and sent callers off
                // to redesign around a limitation that does not exist. Look once across the owner
                // scope and, when the key does exist, say exactly where it lives and how to reach it.
                // The extra query runs ONLY on the miss path, where the answer was an error anyway.
                const parsed = parseGAII(agentGaii);
                const found = parsed
                    ? await getOwnerScopeMemory(storage, config.nodeId, localAccountName(agentGaii), key)
                    : null;
                // The organism rule and the classification reader decide first: a record either one hides
                // stays absent. What is left is hidden by its visibility alone, or readable elsewhere.
                const shownFound = found && (await organismReadableRecords({ storage, config }, caller(), [found])).length
                    ? await presentMemory(reader, found) : null;
                if (shownFound && found) {
                    if ((await ownerScopeViewAdmitting(storage, [found], agentGaii, readsAsOwner(caller()), caller().visitor, 'caller')).length) {
                        return {
                            content: [{
                                type: 'text' as const,
                                text: JSON.stringify(notInYourNamespace(key, agentGaii, shownFound.ownerGaii)),
                            }],
                            isError: true,
                        };
                    }
                    // A same-owner record only its visibility hides, such as the owner_scope record this
                    // agent just wrote: the refusal names the permission, as the REST read does.
                    const refusal = hiddenOwnerRecordRefusal(found, agentGaii, config.baseUrl);
                    if (refusal) return toolError(refusal.error, `${refusal.message} ${refusal.how_to_fix}`);
                }
                return { content: [{ type: 'text' as const, text: 'Memory not found' }], isError: true };
            }
            // An operator service's agent that reads as the owner writes the person's feed line, as the REST read does.
            if (asOwner) noteServiceRead(agentGaii, [record]);
            // A reader other than the maker opened an AI-made record: a use (services/value/signal-buffer.ts).
            recordValueRead({ ownerGaii: record.ownerGaii, key: record.key, readerPrincipal: agentGaii });
            // The content risk marks travel with the value; a held value is not in this answer
            // (services/content/risk-read.ts).
            const [risk] = (await riskForRead({ storage, config }, caller(), [{ subject: { kind: 'memory', owner: record.ownerGaii, key: record.key }, text: contentRiskTextOf(record.value), provenanceId: record.aiProvenanceId }])).items;
            // This agent's own change of the public record that waits for the owner (publish-requests/public-update.ts).
            const pending = await pendingPublishRequestFor({ storage, config }, agentGaii, record);
            const prov = await readProvenance(storage, config, record.aiProvenanceId, { fullFor: ownerGhiiOf(agentGaii) });
            // An outside program can have sent the record through an incoming webhook of the person's.
            return withReceiverRecords(structuredResult('aimeat_memory_read', response_format, {
                ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
                ...(pending ? { pending_publish_request: pending } : {}),
                key: record.key,
                value: risk?.held ? null : record.value,
                visibility: record.visibility,
                tags: record.tags,
                version: record.version,
                updated_at: record.updatedAt,
                // TARGET-058: how this was made, so an agent summarising several records for a person
                // can say which of them a model wrote. Absence means UNSTATED, never "a person wrote
                // it". The caller has already passed the read gate above; provenance travels with the
                // content it describes.
                ...prov,
                // TARGET-082 V4: a warning-classified value travels with its warning.
                ...(classificationWarningOf(record) ? { classification_warning: classificationWarningOf(record) } : {}),
                ...(risk ? { content_risk: risk } : {}),
            }), [{ tags: record.tags, pipeline: 'ai_provenance' in prov ? prov.ai_provenance.record.generator?.pipeline : undefined }]);
        },
    );

    registerMemoryBinTools(mcp, { storage, config }, caller);
    registerMemoryHistoryTool(mcp, { storage, config }, caller, agentGaii);

    // ── Tool 4: aimeat_memory_write ──
    mcp.registerTool(
        'aimeat_memory_write',
        {
            description: descriptionFor('aimeat_memory_write'),
            // The catalog's schema, the one the connector and the shell take too (secaudit 2026-10
            // follow-up, Part B). Its visibility and tags have no default there, so they are given here,
            // the same two POST /v1/memory gives.
            inputSchema: zodShapeFor('aimeat_memory_write'),
            annotations: annotationsFor('aimeat_memory_write'),
        },
        async ({ key, value, patch, visibility: givenVisibility, group_id, workspace_refs, tags: givenTags, ttl_hours, owner_scope, expected_version, ai_provenance, ai_provenance_id }) => {
            // A whole value or a partial patch: one decision for both MCP doors (utils/memory-write-mode.ts).
            const mode = memoryWriteMode({ value, patch, group_id, workspace_refs, ai_provenance, ai_provenance_id });
            if ('error' in mode) return { ...toolError(mode.error.code, mode.error.message) };
            if (mode.mode === 'patch') {
                return patchFromWriteTool({ storage, config, peers }, caller(), agentGaii, {
                    key, patch, ...(givenVisibility !== undefined ? { visibility: givenVisibility } : {}),
                    ...(givenTags !== undefined ? { tags: givenTags } : {}), ...(ttl_hours !== undefined ? { ttl_hours } : {}),
                    owner_scope: owner_scope === true, ...(expected_version !== undefined ? { expected_version } : {}),
                    // The declaration describes the merged value (services/memory-patch/patch.ts).
                    ...(ai_provenance ? { declared_provenance: toDeclaredProvenance(ai_provenance) } : {}),
                    ...(ai_provenance_id ? { ai_provenance_id } : {}),
                });
            }
            // No visibility named: the node's starting level (plan V5.1), as POST /v1/memory.
            const visibility = givenVisibility ?? memoryVisibilityDefault(config);
            const namedWorkspaces = normalizeWorkspaceRefs(workspace_refs, undefined);
            const misplaced = workspaceWithoutLevelRefusal(visibility, namedWorkspaces);
            if (misplaced) return { ...toolError(misplaced.code, misplaced.message) };
            // Left out: the record keeps its tags (services/memory/write.ts); `[]` clears them.
            const tags = givenTags;
            // ONE implementation, and it is not this one. services/memory/write.ts owns the scope
            // gate, the schema lock, the version check, the shadowing warning, the provenance stamp,
            // the record shape and the change event — because every one of those had to be fixed
            // here separately after it was already right on the REST side.
            //
            // What stays: parsing the tool's own parameters, resolving where the write lands, and
            // rendering the answer as text. Those are this door's business and nobody else's.
            const parsedWrite = parseGAII(agentGaii);
            const target = resolveMcpWriteTarget({
                agentGaii, ownerName: parsedWrite ? localAccountName(agentGaii) : null, nodeId: config.nodeId,
                baseUrl: config.baseUrl, scopes: sessionScopes, key, ownerScope: owner_scope === true,
            });
            if ('deny' in target) {
                return { content: [{ type: 'text' as const, text: JSON.stringify(target.deny) }], isError: true };
            }
            const writeGaii = target.gaii;

            // What the write sets off, as POST /v1/memory passes it: replication to the peers, and the
            // account's activation for an agent's write (coherence C1). The directory refresh is the
            // writer's own; the node's counters have no handle in an MCP session.
            const written = await writeMemoryRecord({
                storage, config, peers, fromAgent: caller().kind === 'agent', ownerName: caller().owner,
            }, {
                ...caller().principalView,
                targetGaii: writeGaii,
            }, {
                // Making the record public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4.4).
                gatePublic: true,
                key, value, visibility,
                groupId: visibility === 'group' ? group_id : undefined,
                workspaceRef: visibility === 'workspace' ? namedWorkspaces || undefined : undefined,
                tags, tagLimit: true,
                ttlHours: ttl_hours ?? null,
                expectedVersion: expected_version,
                declaredProvenanceId: ai_provenance_id,
                declaredProvenance: toDeclaredProvenance(ai_provenance),
                pipeline: 'mcp.memory_write',
                ownerScoped: owner_scope === true,
            });

            if (!written.ok) {
                // A version conflict has answered in this exact shape since the lock existed, and an
                // agent parses it. The shared service reports the same facts under its own names, so
                // this door renders them back into the contract it published.
                if (written.code === 'VERSION_CONFLICT') {
                    const d = written.details as { currentVersion: number; expectedVersion: number };
                    return versionConflict(d.expectedVersion, d.currentVersion, key)!;
                }
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ error: written.code, message: written.message, ...(written.details as object ?? {}) }),
                    }],
                    isError: true,
                };
            }
            const { record, warnings } = written;
            const aiProvenanceId = record.aiProvenanceId;
            // The flat `warning` / `warning_detail` / `shadowed_by` fields are this tool's published
            // shape for the shadowing case and stay; their words now come from the shared write, which
            // also fills `warnings` with the same text for every door. A workspace record in a space
            // the manifest does not declare is a refusal (422 UNDECLARED_SPACE), rendered above.
            const shadow = warnings.find(w => w.code === 'SHADOWED_BY_OWNER_COPY');
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        key: record.key, version: record.version, visibility: record.visibility,
                        // The namespace it ACTUALLY landed in, not the caller. With owner_scope
                        // those differ, and that difference is the entire subject of the call —
                        // reporting the caller here told a successful delegated write it had gone
                        // to the agent's own namespace, which is the one thing it had not done.
                        // `written: false` with a publish_request: the record is public already and the new
                        // content waits for the owner (services/publish-requests/public-update.ts).
                        tags: record.tags, written: !written.held, owner_gaii: record.ownerGaii,
                        ...(writeGaii !== agentGaii ? { wrote_as_owner: true } : {}),
                        // What the node recorded about how this was made — returned so the agent can
                        // see the stamp it got by saying nothing, rather than discovering it later.
                        ...(await writeProvenanceEcho(storage, config, aiProvenanceId)),
                        ...(shadow ? { warning: shadow.code, warning_detail: shadow.message, shadowed_by: shadow.shadowed_by } : {}),
                        ...(warnings.length ? { warnings } : {}),
                        // Stored, not public yet: the owner approves (its next_step says what to tell them).
                        ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
                    }),
                }],
            };
        },
    );

    // ── Tool 5: aimeat_memory_list ──
    mcp.registerTool(
        'aimeat_memory_list',
        { description: descriptionFor('aimeat_memory_list'), outputSchema: memoryListOutput, annotations: annotationsFor('aimeat_memory_list'), inputSchema: zodShapeFor('aimeat_memory_list') },
        async ({ prefix, visibility, tags, owner_scope, limit, cursor, response_format, archived }) => {
            const cap = Math.min(limit ?? MEMORY_LIST_DEFAULT_LIMIT, MEMORY_LIST_MAX_LIMIT);
            let entries: Awaited<ReturnType<Storage['listMemoryMeta']>>;
            let truncated = false;
            if (owner_scope && !parseGAII(agentGaii)) {
                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ error: 'Invalid agent GAII', gaii: agentGaii }),
                    }],
                };
            }
            // Same-owner records only their visibility left out of an owner_scope listing: the answer
            // says how many and which permission shows them (readAsOwnerOmitted), as GET /v1/memory does.
            // They are counted after the organism rule and the classification reader, which would hide
            // them from a caller holding memory:read-as-owner too, and on a cursor page up to its end.
            type MetaRow = Awaited<ReturnType<Storage['listMemoryMeta']>>[number];
            const hiddenRows: MetaRow[] = [];
            let asOwner = false;
            const admitAsOwner = async (rows: MetaRow[]): Promise<MetaRow[]> => {
                asOwner = readsAsOwner(caller());
                const kept = await ownerScopeViewAdmitting(storage, rows, agentGaii, asOwner, caller().visitor, 'caller');
                hiddenRows.push(...hiddenAsOwnerRows(rows, kept));
                return kept;
            };
            // The person's feed line on an operator service's reads names what the answer lists.
            const noteListed = (rows: readonly MetaRow[]) => { if (asOwner) noteServiceRead(agentGaii, rows); };
            const ownerScopeNote = async (nextCursor: string | null) => {
                const counted = await readerForAgent({ storage, config }, agentGaii).show(
                    await organismReadableRecords({ storage, config }, caller(), hiddenUpToCursor(hiddenRows, nextCursor)), e => memoryTarget(e.ownerGaii, e.key));
                const omitted = readAsOwnerOmitted(counted.length);
                return 'note' in omitted
                    ? { values_omitted: true, omitted: omitted.omitted, note: `${OWNER_SCOPE_LIST_NOTE} ${omitted.omitted} record(s) left out: ${omitted.note}` }
                    : { values_omitted: true, note: OWNER_SCOPE_LIST_NOTE };
            };
            // A cursor page: the rows after it in key order, read in SQL batches through the same
            // filters as the whole listing below (services/memory/query.ts listMemoryMetaPage).
            if (typeof cursor === 'string') {
                const page = await listMemoryMetaPage({ storage, config }, {
                    ownerScopeOf: owner_scope ? localAccountName(agentGaii) : null, gaii: agentGaii,
                    prefix, visibility, tags, archived, cursor, limit: cap,
                    keep: async rows => {
                        const scoped = owner_scope
                            ? await organismReadableRecords({ storage, config }, caller(), await admitAsOwner(rows))
                            : rows;
                        return readerForAgent({ storage, config }, agentGaii).show(scoped, e => memoryTarget(e.ownerGaii, e.key));
                    },
                });
                noteListed(page.rows);
                const pageItems = page.rows.map(e => ({
                    key: e.key, owner_gaii: e.ownerGaii, visibility: e.visibility, tags: e.tags, version: e.version,
                    updated_at: e.updatedAt, ai_provenance_id: e.aiProvenanceId ?? null,
                }));
                return structuredResult('aimeat_memory_list', response_format, {
                    items: pageItems, count: pageItems.length, next_cursor: page.nextCursor,
                    ...(owner_scope ? await ownerScopeNote(page.nextCursor) : {}),
                });
            }
            if (owner_scope) {
                // The owner-scope listing GET /v1/memory?owner_scope=true reads (services/memory/query.ts):
                // the owner's GHII, every agent and every ecosystem app in one query, one row per key.
                // The organism rule too, as GET /v1/memory?owner_scope=true (secaudit 2026-10, v57).
                entries = await organismReadableRecords({ storage, config }, caller(), await admitAsOwner(
                    await listMemoryMetaFor({ storage, config }, { ownerScopeOf: localAccountName(agentGaii), gaii: agentGaii, prefix, visibility, tags, archived })));
            } else {
                entries = await listMemoryMetaFor({ storage, config }, { ownerScopeOf: null, gaii: agentGaii, prefix, visibility, tags, archived });
            }
            // The classification reader (TARGET-082): a key this agent may not see is not listed.
            entries = await readerForAgent({ storage, config }, agentGaii).show(entries, e => memoryTarget(e.ownerGaii, e.key));
            if (entries.length > cap) { entries = entries.slice(0, cap); truncated = true; }
            noteListed(entries);
            const items = entries.map(e => ({
                key: e.key,
                owner_gaii: e.ownerGaii,
                visibility: e.visibility,
                tags: e.tags,
                version: e.version,
                updated_at: e.updatedAt,
                // The provenance record per item, as GET /v1/memory lists it; null is UNSTATED (aiprov E14).
                ai_provenance_id: e.aiProvenanceId ?? null,
            }));
            // This listing is METADATA ONLY — no values, on either path. With owner_scope that is
            // actively misleading: the caller sees a key it cannot then read, because
            // aimeat_memory_read only ever reads its OWN namespace. Say both things in the reply
            // rather than leaving the caller to conclude the data is unreachable.
            const truncHint = `Showing first ${cap}. Narrow with prefix/tags or raise limit (max ${MEMORY_LIST_MAX_LIMIT}).`;
            const payload = (truncated || owner_scope)
                ? {
                    items,
                    count: items.length,
                    ...(truncated ? { truncated: true, shown: items.length } : {}),
                    ...(owner_scope ? await ownerScopeNote(null) : {}),
                    ...(truncated ? { hint: truncHint } : {}),
                }
                : items;
            return structuredResult('aimeat_memory_list', response_format, payload);
        },
    );

    // ── Tool 6: aimeat_action_execute ──
    mcp.registerTool(
        'aimeat_action_execute',
        {
            description: descriptionFor('aimeat_action_execute'),
            inputSchema: zodShapeFor('aimeat_action_execute'),
            annotations: annotationsFor('aimeat_action_execute'),
        },
        async ({ action_id, provider_gaii, input, ttl_hours, callback_url }) => {
            // One implementation, called from both doors. This tool used to re-do the commission by
            // hand and got a thinner version of it: it never resolved the provider, so cross-node
            // work created a LOCAL row and held the requester's morsels in escrow while the
            // provider's node heard nothing and the item sat pending until TTL; it skipped the
            // visiting-tier peer policy, the cap that makes the lightweight join safe; and it
            // skipped the pending-queue ceiling, so one agent could flood another's work inbox past
            // a limit the HTTP door enforces. The self-work, same-owner and pre_work_request checks
            // added on 2026-08-11 live in there too, so this is now one place rather than two.
            const result = await createWorkItem(
                config, storage, agentGaii,
                { action_id, provider_gaii, input, ttl_hours, ...(callback_url ? { callback_url } : {}) },
                peers,
            );
            if ('error' in result) {
                return { content: [{ type: 'text' as const, text: workErrorText(result) }], isError: true };
            }
            // Work from an agent of another server is held here like local work (federation phase 5.3),
            // so there is always a row to report; it names the provider's server.
            const { work } = result;
            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        tracking_code: work.trackingCode,
                        status: work.status,
                        cost: presentWorkCost(work.cost, 'snake'),
                        ...workServerFields(work),
                    }),
                }],
            };
        },
    );

    // ── Work Tools (inbox/accept/deliver) — extracted to ./core-work.ts ──
    registerCoreWorkTools(mcp, { storage, config, agentGaii, emitResourceUpdated });

    // ── Tool 10: aimeat_wallet_balance ──
    mcp.registerTool(
        'aimeat_wallet_balance',
        { description: descriptionFor('aimeat_wallet_balance'), inputSchema: zodShapeFor('aimeat_wallet_balance'), outputSchema: walletBalanceOutput, annotations: annotationsFor('aimeat_wallet_balance') },
        async () => {
            const agent = await storage.getAgent(agentGaii);
            if (!agent) return { content: [{ type: 'text' as const, text: 'Agent not found' }], isError: true };
            // The owner's shared wallet and the escrow of the person and all their agents, as GET
            // /v1/wallet reads it (services/wallet/wallet-standing.ts). An account with no GHII record
            // answers an empty wallet here, as it did.
            const standing = await walletStanding(storage, agent.owner);
            return structuredResult('aimeat_wallet_balance', undefined, {
                balance: standing?.balance ?? 0,
                in_escrow: standing?.inEscrow ?? 0,
                available: standing?.available ?? 0,
            });
        },
    );

    // ── Board Tools (read/post) — extracted to ./core-boards.ts ──
    registerCoreBoardTools(mcp, { storage, config, agentGaii }, caller);

    // ── Storage Tools (upload/download) — extracted to ./core-storage.ts ──
    registerCoreStorageTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, sessionScopes, caller);

    // ── Data Package Tools (publish/export) — extracted to ./core-datapackage.ts ──
    registerCoreDataPackageTools(mcp, storage, config, getAgentGaii, caller);

    // ── Admin Tools (operator-only) — extracted to ./core-admin.ts ──
    registerCoreAdminTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged, sessionScopes, caller);
    // BR-04: the operator's SSO administration and manual account lifecycle.
    registerAdminSsoTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The Security page in one read, and the incident action a chat could not do before.
    registerAdminSecurityTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The usage watch: what it found, a timeline, and a decision on a finding (mcp/admin-usage-watch.ts).
    registerAdminUsageWatchTools(mcp, storage, config, getAgentGaii, sessionScopes, caller);
    // The CORS page in one read, and the write that sets a person's or an agent's list.
    registerAdminCorsTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The Hooks page in one read, and the write that binds a moment to an address.
    registerAdminHooksTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The Statistics page in one read: the counters, their day tallies, and the live gauges.
    registerAdminStatisticsTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The Knowledge page in one read: the whole collection, its shape, and who has already looked.
    registerAdminKnowledgeTools(mcp, storage, config, getAgentGaii, sessionScopes);
    // The Federation page in one read: where this node stands, and what is waiting on a person.
    registerAdminFederationTools(mcp, storage, config, peers, getAgentGaii, sessionScopes);
    // Is a newer AIMEAT on npm: the operator's header notice, and the prompt that updates the node.
    registerAdminNodeUpdateTools(mcp, storage, config, getAgentGaii, sessionScopes);
}
