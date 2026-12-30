/**
 * @file workspaces.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for organism WORKSPACES — the manifest-driven document/record spaces an
 *   organism holds (organism.{id}.w.{ws}.*). Makes the feature first-class for agents instead of
 *   requiring them to hand-construct memory keys: list workspaces, read a workspace (an index of
 *   titles first, then the instances asked for by id), write a draft, publish it, and add a markdown
 *   document.
 *
 *   Identity model (v1): operations run as the agent's OWNER GHII (owner@node). This is the primary
 *   case — the owner's own agent working in the owner's organism. Reads/writes therefore see exactly
 *   what the owner's UI sees. Cross-owner member edits (another owner's agent in a shared org) are a
 *   deferred edge case. Publish honours the publish gate: if it's on, the tool files the approval
 *   POST /v1/organisms/:id/publish files and answers PUBLISH_APPROVAL_REQUIRED naming it; nothing is
 *   published until a person approves it, and a repeated call answers the same approval.
 * @structure registerWorkspaceTools(mcp, storage, config, getAgentGaii, emitU, emitL, scopes, caller)
 *   - aimeat_workspace_list / _read / _write_draft / _publish / _add_document / _delete / _create
 *   - _access (request/list/decide) + _member_grant / _member_revoke / _members (creator-managed roles)
 * @usage import { registerWorkspaceTools } from './workspaces.js';
 * @version-history
 *   2026-12-30 — The member tools are registered without bareOwner: the access request list reads its records
 *     through services/organism-read/workspace-access-requests.ts (security review portion 98).
 *   2026-12-29 — aimeat_workspace_object_delete tells the owner when the agent deletes a record it may not read
 *     (services/classification/unread-delete.ts).
 *   2026-12-29 — aimeat_workspace_follow and aimeat_workspace_follows (./workspace-follow.ts).
 *   2026-12-26 — aimeat_workspace_update names QUOTA_EXCEEDED where the organism has no room for a schema
 *     lock (security review portion 72, F-7e4aeccbbb).
 *   2026-12-15 — aimeat_workspace_object_delete asks the workflow check of the key it removes as well
 *     (workflowKeyRefusal), so a dotted ws or a space name in place of the namespace no longer deletes
 *     a workflow record past the workflow service (security review M16, F-f573d38502, coherence K2).
 *     The access request's record write and consent moved to services/workspace/operations/access-request.ts with
 *     the request itself, so the local writeRecord and ensureConsent helpers are gone.
 *   2026-12-14 — aimeat_workspace_publish with the publish review gate on files the approval the REST
 *     publish files (services/workspace/operations/publish-approval.ts) and answers `PUBLISH_APPROVAL_REQUIRED: …`
 *     with the approval's id and where it is decided; it answered GATE_ENABLED and filed nothing.
 *   2026-12-13 — aimeat_workspace_object_delete runs afterRecordsGone (services/workspace/records-delete-op.ts)
 *     after the rows go, the function the batch delete runs too: the document's marks and its section
 *     filing are removed by one function on both paths (coherence review 2026-12-13, C7).
 *   2026-12-11 — aimeat_workspace_object_delete tells the workspace's live domain, as the batched REST
 *     delete does (deleteWorkspaceInstance emits it): an open page of the workspace did not hear the
 *     delete. A deleted published copy names its key, so a stream following the public share hears it.
 *   2026-12-08 — aimeat_workspace_update takes workflow_agent_model, as PUT /v1/organisms/:id/workspace does.
 *   2026-12-07 — aimeat_workspace_publish takes `note`, the agent's note to the person who approves a
 *     publish that waits (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   2026-12-06 — aimeat_workspace_object_delete also removes the copies the organism holds itself
 *     when the caller is an organism owner or admin or the workspace's creator
 *     (services/workspace/place-held.ts managesPlaceHeld), in its rows check and in the delete.
 *   2026-12-06 — _revert_to_draft reopens a record stored only under its bare key, and its refusal names both keys.
 *   2026-12-05 — _revert_to_draft and _object_delete refuse a workspace workflow's record and name the workflow tool (services/place/workflow-space.ts).
 *   2026-12-03 — Reopening a record meets the workspace's agent policy (services/place/agent-policy.ts).
 *   2026-11-21 — A refusal of a space's writeRole (services/place/write-role.ts) reads
 *     `ACCESS_DENIED: …`, as the fenced-space refusals do.
 *   2026-11-21 — aimeat_workspace_update takes expected_version: a stale manifest version answers
 *     VERSION_CONFLICT, the refusal PUT /v1/organisms/:id/workspace answers 409.
 *   2026-11-19 — aimeat_workspace_share takes ics_key, the calendar feed key of the same share route.
 *   2026-11-15 — aimeat_workspace_object_delete asks the workspace write rule (checkOrganismNamespaceAccess,
 *     'write', on the record key) as aimeat_workspace_write and DELETE /v1/memory/:key do: a member
 *     without the contributor role is refused with CONSENT_REQUIRED (E2E audit M073).
 *   2026-11-15 — aimeat_workspace_object_delete asks the team approval gate (services/team-record/action-gate.ts, T7).
 *   2026-11-14 — roleOf asks organismMemberGate, the role the REST workspace routes ask; an attached
 *     agent's owner who left takes its agents with it, so no caller's answer changes (parity section
 *     WS-UPDATE; structure programme 2026-11, unit 2b phase B).
 *   2026-11-13 — denyReason and aimeat_workspace_revert_to_draft's role read the organism through
 *     services/organism-read/member.ts, the gate the REST workspace routes ask (requireMember); the
 *     revert reads the organism once (structure programme 2026-11, unit 2b).
 *   2026-11-13 — The meta.* role (memberRoleOf) is services/workspace-share.ts memberRoleOf, the rule the
 *     REST routes ask; its answer here is unchanged (structure programme 2026-11, unit 7).
 *   2026-11-13 — aimeat_workspace_read hands archived ('only') to readWorkspaceOp (unit 3b).
 *   2026-11-08 — findWsEntry is the gate's (services/organism-gate.ts, workspaceRegistrations), so the
 *     access, member and transfer tools name the creator the REST gate and the access layer name
 *     (secaudit2026nov08 round 14, mcp/workspaces.ts:findWsEntry:first-store-order-registry-copy).
 *   2026-11-24 — aimeat_workspace_read is the bounded read (services/workspace/internal/read-page.ts): limit,
 *     cursor and q page the index, and a batch-open stops at the tool answer budget.
 *   2026-10-27 — aimeat_workspace_object_delete and _revert_to_draft ask the fenced-space rule for the
 *     workspace the record's key lies in, not the ws argument (secaudit2026oct26,
 *     mcp-workspace:delete-fence-ws-from-input).
 *   2026-10-24 — aimeat_workspace_revert_to_draft asks the organism rule's write test with the draft's
 *     key, so a viewer's agent does not write a draft through a reopen (secaudit2026oct22).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-18 — aimeat_workspace_revert_to_draft takes a space by its name as well as its namespace
 *     (resolveSpaceNamespace), as _write does and as POST /v1/organisms/:id/revert now does; _publish
 *     does it in publishWorkspaceOp. A name used to answer "declares no space" beside a list that
 *     showed it.
 *   2026-10-18 — aimeat_workspace_update: a new name meets the detection rules written for
 *     workspaces (classifyContainerAfterWrite; plan doc-mvdipuyqraas, L1.6).
 *   2026-10-18 — aimeat_workspace_share asks the publish gate with the session's caller: opening the
 *     share to anyone with the link answers `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   2026-10-16 — aimeat_workspace_share runs setWorkspaceShareOp (services/workspace-share.ts), the code
 *     PUT /v1/organisms/:id/workspace/share runs: an AI that published a page can now hand out its link.
 *   2026-10-16 — A catch-all failure carries the caught error (withCaughtError, mcp/tool-fault.ts): an internal exception is logged, reported and answered with a sentence instead of its text (QA audit E5-01, D2-01).
 *   2026-10-13 — The permission organism:direct (services/place/fenced-space.ts, ruled by the developer on
 *     2026-10-13). The workspace operations' caller is built on every call with the request's own
 *     scopes (it was built once at registration), and the reopen and the delete hand those scopes to
 *     the rule: a session that covers the word writes a record space that names extensions directly.
 *     aimeat_workspace_update hands the session to updateWorkspaceMeta, which refuses a change to
 *     such a space's list to a session without the word (ACCESS_DENIED), and
 *     aimeat_workspace_object_delete asks the rule for the record's bare key too, which is what
 *     names a workspace's manifest record.
 *   2026-10-13 — aimeat_workspace_revert_to_draft and aimeat_workspace_object_delete ask the
 *     fenced-space rule (services/place/fenced-space.ts) before they write: a record space that names
 *     extensions takes an agent's reopen or delete only through one of them (ruled by the developer on
 *     2026-10-13). The refusal reads `ACCESS_DENIED: ...` on these two and on _write and _publish.
 *   2026-10-06 — aimeat_organism_overview, aimeat_workspace_publish and aimeat_workspace_update take the
 *     catalog's schema too; include_archived, expected_version and apps are on the catalog entry now
 *     (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9). The row, document and member-change tools receive it too.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.27.1 -- 2026-10-06 -- The workspace operations' caller carries the session's scopes, so
 *     aimeat_workspace_write asks provenance:write of the session too; its scope refusal reads
 *     `SCOPE_DENIED: ...` (secaudit 2026-10 last items, F2).
 *   v1.27.0 -- 2026-10-02 -- Takes the session's scopes and hands them to the row tools.
 *   v1.26.0 -- 2026-09-29 -- aimeat_workspace_read and the two overviews pass the agent's classification
 *     reader (TARGET-082).
 *   v1.25.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   v1.25.0 -- 2026-09-25 -- A member's change to a workspace: aimeat_workspace_space_add,
 *     aimeat_workspace_sections_set and aimeat_workspace_suggestions (./workspace-member-changes.ts).
 *     _update takes `member_changes`, the workspace's rule for them. _object_delete takes the deleted
 *     id out of the section index through services/workspace-member-changes.ts, which keeps the
 *     index's owner; it wrote the index under the caller and deleted the creator's copy.
 *   v1.24.0 -- 2026-09-24 -- readManifest is services/workspace-meta.ts readWorkspaceManifest: the copy
 *     of the manifest that counts, not the first copy the store returned.
 *   v1.23.0 -- 2026-09-13 -- _write, _publish and _revert_to_draft answer the shared UNDECLARED_SPACE
 *     refusal (the developer's decision: a space the workspace manifest does not declare is refused
 *     on every door) as `{ error, message, namespace, declared_spaces, how_to_fix }`, the shape
 *     aimeat_memory_write gives it. _write answered a sentence of its own for the same case; _revert
 *     wrote a draft into such a space.
 *   v1.22.0 -- 2026-09-05 -- The bodies of _read, _write and _publish move to
 *     services/workspace-tool-ops.ts, a pure extraction, so the extension sandbox's ctx.workspace
 *     runs the same three operations as its caller instead of a fourth copy of who may write a
 *     workspace record. The tools render the same messages they always did.
 *   v1.21.0 -- 2026-09-03 -- The index read returns `schemas`, the locked JSON Schemas keyed by
 *     namespace, in the shape _update takes back. An agent could replace a workspace's schemas but
 *     had no way to read them: _update's own advice was GET /v1/memory/{key}/schema, a call an
 *     MCP-only client cannot make, so the safe read-edit-write round-trip was impossible and an
 *     update dropped whatever the previous schema said. Index only: the batch-open branch is about
 *     one record's content. Same field on the REST read and the connector door.
 *   v1.20.0 -- 2026-08-26 -- Workspace ROW spaces. The index read reports a row space as a COUNT and
 *     a span rather than as rows, which is the property the whole backing exists for: this read
 *     materialises every memory value to derive a title and truncates at 5000 with no signal, so a
 *     space holding a group's accumulated rows would be both expensive and quietly incomplete here.
 *     The four row TOOLS are ./workspace-rows.ts — a pure extraction at the max-file-lines boundary,
 *     calling the same service the REST routes call.
 *   v1.19.0 -- 2026-08-11 -- August 2026 audit step 8: the WRITE moves out. _publish and
 *     _revert_to_draft call the same publishDraft / revertToDraft that POST /v1/organisms/:id/publish
 *     and /revert call, so the copy that refused a co-member's draft, wrote no decision-log entry and
 *     counted no activation is gone. The record write, the fork collapse and the instance delete are
 *     services/workspace-write.ts, which also runs the fan-out a workspace write always set off from
 *     the web door and never from here: Tracked Response, event-triggered workflows, ecosystem push,
 *     automation recipes, federation replication and emitChange('memory'). _object_delete resolves
 *     the section tree across owners (reading it under the caller found nothing whenever the tree
 *     belonged to the workspace creator, so the unfile did nothing) and records a timeline snapshot.
 *     The idempotent consent grant is the helpers' ensureConsent. Nothing in this file writes to
 *     storage any more.
 *   v1.18.0 -- 2026-08-01 -- TARGET-058 Phase 4. aimeat_workspace_write accepts an `ai_provenance`
 *     declaration and stamps EVERY item through provenanceForWrite() (a batch of twenty records is
 *     twenty sets of bytes); aimeat_workspace_read returns the record on the batch-open branch; and
 *     aimeat_workspace_publish carries the draft's record onto `.version.N` + `.latest`. Two real
 *     losses closed: this tool wrote straight to storage, so agent-written workspace records carried
 *     no provenance at all, and publishing then produced a `.latest` — the copy the read serves and
 *     the label renders from — with none either. Two tools moved out by pure extraction to stay under
 *     max-file-lines: aimeat_workspace_access joins workspace-members.ts (it is the request half of
 *     the same membership concern) and aimeat_workspace_transfer gets workspace-transfer.ts.
 *   v1.15.0 -- 2026-07-11 -- TARGET-028: aimeat_workspace_member_grant/_revoke/_members (proactively add
 *     an existing GHII/GAII member to one or MANY workspaces as viewer|contributor, with revoke/downgrade
 *     and a members listing that shows role + grant source); _access decide gains an explicit `role`.
 *     Role logic now delegates to services/workspace-roles.ts (shared with the REST routes — unified IAM).
 *   v (2026-07-07) -- TARGET-009 S1: _publish takes expected_version (optimistic lock) and runs
 *     the write guards via validateMemoryWrite ctx; _object_delete refuses append-only records.
 *   v1.0.0 -- 2026-06-08 -- Initial: 5 workspace tools wrapping the manifest/draft/publish convention.
 *   v1.1.0 -- 2026-06-08 -- write_draft coerces a JSON-stringified value (clients stringify untyped
 *     object params); add _delete (retract an object) and _create (bootstrap a workspace from a
 *     custom manifest + per-namespace schemas, locked under the owner GHII).
 *   v1.2.0 -- 2026-06-08 -- Per-workspace access: _request_access / _list_requests / _approve_access
 *     (consent-backed, creator-controlled). _read now aggregates across member identities + the
 *     consent guard, so a granted member reads a shared workspace over MCP.
 *   v1.3.0 -- 2026-06-09 -- _export / _import (full-fidelity ZIP backup/restore as base64; size-capped
 *     inline). Reuses services/workspace-export + workspace-import.
 *   v1.3.1 -- 2026-06-09 -- _list aggregates the workspace registry across ALL member identities (was
 *     reading only the caller's own GHII record), so a member who didn't create a workspace no longer
 *     sees an empty list. Matches findWsEntry / _read.
 *   v1.3.2 -- 2026-06-09 -- _write / _object_delete read the manifest via a new readManifest() that
 *     aggregates across members (was caller-GHII only → "No space named X" for non-creator members),
 *     and _write accepts the objectType NAME or its NAMESPACE (small models often pass the namespace).
 *   v1.4.0 -- 2026-06-09 -- Same-owner workspace access: _read/_publish/_object_delete treat same-owner
 *     records as the caller's own (isSameOwner), so a sub-agent uses its owner's workspace and the owner
 *     sees the sub-agent's writes. _write now enforces canWriteWs (creator or granted member) so the
 *     MCP-serve write path matches the REST workspaceAccessMiddleware gate (was looser — wrote ungated).
 *   v1.5.0 -- 2026-06-09 -- Every mutating tool (_write/_publish/_update/_object_delete/_create/_access
 *     request+decide/_transfer import) now emitChange('organisms') so an open workspace view live-updates
 *     over SSE when an agent changes it (the REST org routes already emit; the MCP path was silent).
 *   v1.6.0 -- 2026-06-09 -- Attribution: content drafts + published versions are authored under the
 *     calling AGENT's GAII (writerGaii), not ownerGhii — so the activity feed + participants attribute
 *     an agent's work to the agent. Meta (manifest/registry/schemas/sections) stays under ownerGhii;
 *     writes reuse an existing record's owner (findByKey) to avoid a duplicate under a second identity.
 *   v1.7.0 -- 2026-06-09 -- Member roles: _access decide grants a creator-owned viewer|contributor role
 *     (setWsRole/revokeWsRole), and canWriteWs requires the 'contributor' role only (revocable) instead
 *     of the requester's own contribution consent. _access list now returns members + their roles.
 *   v1.8.0 -- 2026-06-09 -- _read is workspace-level: authorize once on the manifest, then return ALL
 *     content (not per record), so every member of a shared workspace sees each other's contributions.
 *   v1.9.0 -- 2026-06-10 -- Backing gate (the invisible-documents bug): _create normalizes objectTypes
 *     (rejects backing 'storage'/'knowledge', infers mode:'document' from kind:'document'); _write
 *     refuses non-memory spaces instead of silently writing records no read path lists; _read uses
 *     the shared isMemoryBackedSpace() predicate (missing backing = memory) instead of its own filter.
 *   v1.10.0 -- 2026-06-13 -- _organism_overview / _workspace_overview: read-only OKF-style structure
 *     maps (Markdown) so an agent grasps an organism / workspace in one call and navigates straight to
 *     the id it needs. Reuse services/structure-overview.ts; viewer = owner GHII (matches _read).
 *   v1.11.0 -- 2026-07-01 -- _publish change-guard + versioned flag: an unchanged re-publish (contract
 *     agents re-publish the same draft every poll cycle) now returns { skipped:true } instead of
 *     appending a byte-identical .version.N; and publish honours the objectType's `versioned` flag
 *     (default true) so a `versioned:false` space keeps only .latest (no per-publish history).
 *   v1.12.0 -- 2026-07-02 -- Workspace app bindings: _update accepts `apps` (FULL replace, [] clears —
 *     pins published apps {owner, filename} to the workspace via updateWorkspaceMeta) and _read
 *     returns the pinned `apps` list alongside the manifest.
 *   v1.13.0 -- 2026-07-07 -- _read is index-first: DEFAULT returns a lightweight INDEX (per space, each
 *     instance's id/title/updated/version/bytes — titles only, no bodies) instead of every object's full
 *     value in one blob (which grew to 100s of KB, too big for an MCP round-trip). Pass `ids` to
 *     batch-open the FULL value of just those instances. Version history is never surfaced by _read.
 *   v1.14.0 -- 2026-07-11 -- _write + _publish normalize embedded document image URLs (raw /v1/storage
 *     → owner-addressed /v1/pub) and scope those files to the workspace (members-only) via
 *     services/doc-images — MCP-authored docs no longer store images that load for nobody.
 *   v1.16.0 -- 2026-07-16 -- Version-bloat perf: _read/_revert scans exclude `.version.N` rows in SQL
 *     (they were loaded with full values then discarded), _publish computes maxN value-free and
 *     prunes history beyond the retention window (services/workspace-versions; append-only spaces
 *     are never pruned).
 *   v1.18.0 -- 2026-07-31 -- _write takes `items: [...]` (up to 50) and writes them in ONE call, so a
 *     migration costs one client approval prompt instead of one per document (an unanswered prompt
 *     left migrations half-done). All-or-nothing: every item is resolved + schema-validated before
 *     anything is written, because an id-less document gets a generated id and a retried half-batch
 *     would duplicate. Shared normalisation in services/workspace-write-items.ts (all three surfaces).
 *   v1.17.0 -- 2026-07-25 -- _create backfills the whole manifest envelope (manifestVersion/id/name/
 *     kind/status) via the shared backfillManifestEnvelope() instead of only id+status — so a create
 *     supplying just objectTypes validates on the first call (the missing manifestVersion default was
 *     the recurring "workspace create stumbles at the start" cause). The top-level `name` param now
 *     backfills manifest.name too.
 *   v1.19.0 -- 2026-09-14 -- _update's `add_spaces` says how a ROW space is declared. The parameter
 *     documented only the memory shape ({ name, namespace, mode }), and the server filled memory
 *     defaults to match, so a row space added here died on a `versioned: true` nobody had asked for.
 */
import type { McpServer } from '@modelcontextprotocol/server';
import { withCaughtError } from './tool-fault.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { canWriteNamespaceRule } from '../services/place/record-helpers.js';
import { createOrganismGate } from '../services/workspace/operations/gate.js';
import { registerWorkspaceCreateTool } from './workspace-create.js';
import { registerWorkspaceRowTools } from './workspace-rows.js';
import { registerWorkspaceDocumentTools } from './workspace-documents.js';
import { archivedRefusal } from '../services/workspace/operations/write-guards.js';
import { resolveSpaceNamespace } from '../services/workspace/write-items.js';
import { workflowSpaceRefusal, workflowKeyRefusal } from '../services/place/workflow-space.js';
import { parseGAII, localAccountName } from '../utils/gaii.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { checkDeleteGuard } from '../services/place/write-guards.js';
import { canReadWorkspace } from '../services/place/access.js';
import { readerForAgent } from '../services/classification/reader.js';
import { buildOrganismOverview, buildWorkspaceOverview } from '../services/structure/overview.js';
import { updateWorkspaceMeta, WorkspaceMetaError, listOrganismWorkspaceEntries } from '../services/workspace/meta.js';
import { emitChange, workspaceOfKey } from '../services/event-bus.js';
import { updateOrganismStructure } from '../services/structure/snapshot.js';
import { workspaceTarget } from '../services/classification/containers.js';
import { classifyContainerAfterWrite } from '../services/classification/classify-on-write.js';
import { deleteWorkspaceInstance, workspaceInstanceHasRows } from '../services/workspace/write.js';
import { managesPlaceHeld } from '../services/workspace/place-held.js';
import { workspaceCallerOf, readWorkspaceOp, writeWorkspaceDraftsOp, publishWorkspaceOp, type WorkspaceOpsCaller } from '../services/workspace/tool-ops.js';
import { grantWorkspaceRole, revokeWorkspaceRole as revokeWsRoleSvc, type WsRole } from '../services/place/roles.js';
import { registerWorkspaceMemberTools } from './workspace-members.js';
import { registerWorkspaceMemberChangeTools } from './workspace-member-changes.js';
import { registerWorkspaceFollowTools } from './workspace-follow.js';
import { afterRecordsGone } from '../services/workspace/records-delete-op.js';
import { registerWorkspaceTransferTool } from './workspace-transfer.js';
import { toDeclaredProvenance } from '../services/ai/provenance-input.js';
import { logger } from '../utils/logger.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import type { CallerContext } from '../services/caller-context.js';
import { fencedSpaceRefusal } from '../services/place/fenced-space.js';
import { checkOrganismNamespaceAccess } from '../services/place/namespace-access.js';
import { toolError } from './tool-error.js';
import { setWorkspaceShareOp } from '../services/workspace/share.js';
import { cleanApprovalNote } from '../services/organism/operations/approval-context.js';
import { organismMemberGate } from '../services/organism-read/member.js';
import { shareBodyFromToolInput } from '../services/workspace/operations/share-input.js';
import { teamDeleteGate } from '../services/team-record/action-gate.js';

type TextResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

export function registerWorkspaceTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    scopes: string[],
    /** The session's caller (services/caller-context.ts). */
    caller: () => CallerContext,
): void {
    // The organism route helpers, built from the same factory routes/organisms/organisms.ts uses.
    // Publishing a draft, reopening one and appending the gate's decision entry are the SAME
    // operations POST /v1/organisms/:id/publish and /revert perform, and they are already written as
    // plain functions that take identities and return a result rather than an HTTP response — so
    // this door calls them and renders the answer as text, instead of carrying a second copy that
    // drifted apart on the audit trail, the draft owner and the cross-owner draft lookup.
    const H = createOrganismGate(config, storage);
    const agentGaii = getAgentGaii();
    const parsed = parseGAII(agentGaii);
    const ownerName = localAccountName(agentGaii);
    const ownerGhii = `${ownerName}@${config.nodeId}`;
    // The identity that AUTHORS content: an agent's own GAII when an agent is calling (so the activity
    // feed + participants attribute the work to the AGENT, not its owner — the MCP-serve path used to
    // write everything under ownerGhii, collapsing every agent action onto the owner), else the owner
    // GHII. Workspace META (manifest / registry / schemas / sections) stays under ownerGhii.
    const writerGaii = parsed ? agentGaii : ownerGhii;
    // The session caller, in the shape services/workspace/tool-ops.ts takes: the read, the draft
    // write and the publish run there, so the extension sandbox can run them as its caller too.
    // Its roles are the agent role alone: an MCP session is always an agent record (mcp/index.ts).
    // It carries the session's scopes, which two rules read: a provenance declaration asks
    // provenance:write of them as well as of the grant (secaudit 2026-10 last items, F2), and a
    // session that covers organism:direct writes a record space that names extensions directly
    // (services/place/fenced-space.ts). BUILT ON EVERY CALL since 2026-10-13: the scopes are the current
    // request's (mcp/request-authority.ts), which a token refresh can narrow, and a caller built at
    // registration held the words of whichever request registered the tools.
    const opsCaller = (): WorkspaceOpsCaller => {
        const session = caller();
        return workspaceCallerOf({ principal: session.principal, ownerName: session.owner, roles: [...session.roles], scopes: session.scopes }, config);
    };
    const wsRoot = (orgId: string, ws: string) => `organism.${orgId}.w.${ws}`;

    const ok = (obj: unknown): TextResult => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
    const fail = (msg: string): TextResult => ({ content: [{ type: 'text', text: msg }], isError: true });
    /** A refusal from the shared services. The UNDECLARED_SPACE refusal is rendered with its code and
     *  fields, as aimeat_memory_write renders it, so an agent reads the same answer on every door;
     *  every other refusal keeps the plain sentence these tools have always answered with. */
    const failRefusal = (r: { code: string; message: string; details?: Record<string, unknown> }): TextResult =>
        r.code === 'UNDECLARED_SPACE'
            ? fail(JSON.stringify({ error: r.code, message: r.message, ...(r.details ?? {}) }))
            // A scope refusal is new on these tools (F2), so it takes the toolError shape the REST
            // door's code reads in: `SCOPE_DENIED: what happened`. The two refusals of the
            // fenced-space rule (services/place/fenced-space.ts) are new too and take the same shape, and
            // so does the space's writeRole (services/place/write-role.ts, 2026-11-21).
            // The agent policy's hold (services/place/agent-policy.ts) is new as well, and so is the
            // publish review gate's filed approval (services/workspace/operations/publish-approval.ts, 2026-12-14).
            : r.code === 'SCOPE_DENIED' || r.details?.reason === 'FENCED_SPACE' || r.details?.reason === 'FENCE_CHANGE' || r.details?.reason === 'WRITE_ROLE'
                || r.code === 'AGENT_APPROVAL_REQUIRED' || r.code === 'AGENT_APPROVAL_DECLINED' || r.code === 'PUBLISH_APPROVAL_REQUIRED'
                ? fail(`${r.code}: ${r.message}`) : fail(r.message);
    /** The fenced-space rule for one record, as a tool error, or null: a record space that names
     *  extensions takes an agent's reopen or delete only through one of them, unless the session
     *  covers organism:direct. The two tools below ask it themselves because neither hands the
     *  record's key to the organism namespace rule. `whole` is for the delete, which removes the
     *  bare key as well as its suffixed forms: the bare key is what names a workspace's manifest
     *  record, whose removal the same rule refuses to a caller that may not change a fence. */
    const fencedToolError = async (orgId: string, ws: string, namespace: string, id: string, whole = false): Promise<TextResult | null> => {
        const session = caller();
        const base = `${wsRoot(orgId, ws)}.${namespace}.${id}`;
        // The workspace whose fence is asked is the one the key lies in, not the ws argument: a ws
        // that carries the first part of a dotted namespace builds the same key under another
        // workspace's name (secaudit2026oct26, mcp-workspace:delete-fence-ws-from-input).
        const fenceWs = workspaceOfKey(base)?.ws ?? ws;
        const fenced = await fencedSpaceRefusal({ storage, config }, { principal: session.principal, roles: session.roles, scopes: session.scopes },
            orgId, fenceWs, whole ? { keys: [base, `${base}.latest`] } : { key: `${base}.latest` });
        return fenced ? toolError(fenced.code, fenced.message) : null;
    };

    /** Parse a possibly-JSON-stringified object param (manifest / schemas) back to an object. */
    const parseObj = (v: unknown): unknown => {
        // eslint-disable-next-line aimeat/no-silent-catch -- leave as-is
        if (typeof v === 'string') { try { const p = JSON.parse(v); if (p && typeof p === 'object') return p; } catch { /* leave as-is */ } }
        return v;
    };

    /** Membership gate — an organism agent, or the owner is an active member. Returns null if allowed.
     *  The read and the rule are services/organism-read/member.ts, which the REST workspace routes ask
     *  too (requireMember). */
    async function denyReason(orgId: string): Promise<string | null> {
        const gate = await organismMemberGate(storage, orgId, { sub: agentGaii, owner: ownerName });
        if (gate.ok) return null;
        return gate.code === 'NOT_FOUND' ? 'Organism not found' : 'Not an active member of this organism';
    }

    // ── workspace-access helpers (shared with the GET/POST workspace-access routes) ──
    const bareOwner = (gaii: string) => localAccountName(gaii);
    /** Find a workspace's registry entry: the gate's lookup, so the copy that counts names the creator
     *  (workspaceRegistrations), as on the REST routes and in the access layer, never the first copy in
     *  store order (secaudit2026nov08 round 14). */
    const findWsEntry = async (orgId: string, ws: string): Promise<{ createdBy: string; ownerGaii: string; name?: string } | null> => {
        const entry = await H.findWsEntry(orgId, ws);
        if (!entry) return null;
        return { createdBy: entry.createdBy ?? bareOwner(entry.ownerGaii), ownerGaii: entry.ownerGaii, ...(entry.name ? { name: entry.name } : {}) };
    };
    /** The caller's role in an org, or null: services/organism-read/member.ts organismMemberGate, the
     *  role the REST workspace routes ask (requireMember, requireWsManager). The owner's active role,
     *  else 'member' for an agent on the organism's agent list (parity section WS-UPDATE). */
    const roleOf = async (orgId: string): Promise<string | null> => {
        const gate = await organismMemberGate(storage, orgId, { sub: agentGaii, owner: ownerName });
        return gate.ok ? gate.role : null;
    };
    // ── Workspace member roles: viewer = read, contributor = read+write, as a consent the workspace
    //    CREATOR owns on organism.{id}.w.{ws}.**. Delegates to the ONE shared service so the MCP tools,
    //    the REST routes, and the invite-accept path share a single authority path (no ad-hoc fork). ──
    const setWsRole = (creatorGhii: string, orgId: string, ws: string, grantee: string, role: WsRole, source: 'grant' | 'request', grantedBy: string) =>
        grantWorkspaceRole(storage, config, { creatorGhii, orgId, ws, grantee, role, source, grantedBy });
    const revokeWsRole = (creatorGhii: string, orgId: string, ws: string, grantee: string) =>
        revokeWsRoleSvc(storage, config, { creatorGhii, orgId, ws, grantee });
    /** Whether the caller may MANAGE access to a workspace (its creator, or an org admin/creator).
     *  Returns the workspace CREATOR's owner name (grants are owned by the creator), or null if denied. */
    const wsManager = async (orgId: string, ws: string): Promise<{ createdBy: string } | null> => {
        const entry = await findWsEntry(orgId, ws);
        if (!entry) return null;
        const role = await roleOf(orgId);
        if (entry.createdBy === ownerName || role === 'creator' || role === 'admin') return { createdBy: entry.createdBy };
        return null;
    };

    // ── aimeat_workspace_list ──
    mcp.registerTool('aimeat_workspace_list', { description: descriptionFor('aimeat_workspace_list'),
        inputSchema: zodShapeFor('aimeat_workspace_list'),
        annotations: annotationsFor('aimeat_workspace_list') },
        async ({ organism_id }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            // Each workspace is registered under its CREATOR's own GHII registry record — aggregate
            // across all members via the shared helper (also used by organism export).
            const workspaces = await listOrganismWorkspaceEntries(storage, organism_id);
            return ok({ organism_id, workspaces });
        });

    // ── aimeat_workspace_read ──
    // Two modes, one tool. DEFAULT (no `ids`) → the INDEX: per space, the newest instances' id + title +
    // updated + version + byte-size — titles only, NO bodies — plus the manifest + pinned apps, one
    // page per space (`limit`, `cursor`, `q`; services/workspace/internal/read-page.ts). BATCH-OPEN (`ids`
    // given) → the FULL value of the requested instances, up to the tool answer budget, with the rest
    // named in `not_opened`. So the flow is: read the index → pick the ids that likely hold what you
    // need → read those ids. Both calls are bounded by models/answer-budget.ts; until 2026-11-24 the
    // index listed every instance, and a workspace of 1040 records answered with 375 kB.
    mcp.registerTool('aimeat_workspace_read', { description: descriptionFor('aimeat_workspace_read'),
        inputSchema: zodShapeFor('aimeat_workspace_read'),
        annotations: annotationsFor('aimeat_workspace_read') },
        async ({ organism_id, ws, ids, space, include_archived, archived, limit, cursor, q }): Promise<TextResult> => {
            // The work is services/workspace/tool-ops.ts, which the extension sandbox's
            // ctx.workspace calls as well: a workspace is SHARED, authorization is at the workspace
            // level (whoever may read the manifest sees all of its content), version history is
            // never surfaced, and row spaces answer with a count.
            const r = await readWorkspaceOp({ storage, config }, opsCaller(), {
                organismId: organism_id, ws, ids, space, includeArchived: include_archived,
                ...(archived ? { archived } : {}),
                reader: readerForAgent({ storage, config }, agentGaii),
                // An MCP answer has a size limit, so this read is always the bounded one.
                bounded: { limit, cursor, q },
            });
            return r.ok ? ok(r.data) : fail(r.message);
        });

    // ── aimeat_organism_overview ── (OKF-style structure map of the whole organism)
    mcp.registerTool('aimeat_organism_overview', { description: descriptionFor('aimeat_organism_overview'),
        inputSchema: zodShapeFor('aimeat_organism_overview'),
        annotations: annotationsFor('aimeat_organism_overview') },
        async ({ organism_id, include_archived }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const { markdown } = await buildOrganismOverview(storage, config, { orgId: organism_id, viewerGaii: ownerGhii, includeArchived: include_archived, reader: readerForAgent({ storage, config }, agentGaii) });
            return { content: [{ type: 'text', text: markdown }] };
        });

    // ── aimeat_workspace_overview ── (OKF-style structure map of ONE workspace)
    mcp.registerTool('aimeat_workspace_overview', { description: descriptionFor('aimeat_workspace_overview'),
        inputSchema: zodShapeFor('aimeat_workspace_overview'),
        annotations: annotationsFor('aimeat_workspace_overview') },
        async ({ organism_id, ws }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            const { markdown } = await buildWorkspaceOverview(storage, config, { orgId: organism_id, ws, viewerGaii: ownerGhii, reader: readerForAgent({ storage, config }, agentGaii) });
            return { content: [{ type: 'text', text: markdown }] };
        });

    // ── aimeat_workspace_write_draft ──
    mcp.registerTool('aimeat_workspace_write', { description: descriptionFor('aimeat_workspace_write'),
        inputSchema: zodShapeFor('aimeat_workspace_write'),
        annotations: annotationsFor('aimeat_workspace_write') },
        async ({ organism_id, ws, space, value, id, section, items, ai_provenance, ai_provenance_id }): Promise<TextResult> => {
            // services/workspace/tool-ops.ts: membership, the organism namespace rule, every item
            // resolved and schema-validated before any is written, the archive flags, the memory
            // ceilings, one provenance record per item, and the fan-out a workspace write sets off.
            // The extension sandbox's ctx.workspace.write is the same function.
            const r = await writeWorkspaceDraftsOp({ storage, config }, opsCaller(), {
                organismId: organism_id, ws, space, value, id, section, items,
                aiProvenance: toDeclaredProvenance(ai_provenance), aiProvenanceId: ai_provenance_id,
                pipeline: 'mcp.workspace_write',
            });
            return r.ok ? ok(r.data) : failRefusal(r);
        });

    // ── aimeat_workspace_publish ──
    mcp.registerTool('aimeat_workspace_publish', { description: descriptionFor('aimeat_workspace_publish'),
        inputSchema: zodShapeFor('aimeat_workspace_publish'),
        annotations: annotationsFor('aimeat_workspace_publish') },
        async ({ organism_id, ws, namespace, id, expected_version, note }): Promise<TextResult> => {
            // services/workspace/tool-ops.ts: membership, the meta.* role, the archive flag, the
            // publish gate (read across every owner), then the same publishDraft POST
            // /v1/organisms/:id/publish calls, the decision-log entry and the timeline snapshot.
            // `note` is checked as the route checks it (services/organism/operations/approval-context.ts).
            const cleaned = cleanApprovalNote(note);
            if (!cleaned.ok) return toolError('INVALID_INPUT', cleaned.message);
            // onGate 'ask': with the publish review gate on, the approval the REST route files is filed
            // (or the pending one answered) and the call is refused PUBLISH_APPROVAL_REQUIRED naming it.
            const r = await publishWorkspaceOp({ storage, config }, opsCaller(), { organismId: organism_id, ws, namespace, id, expectedVersion: expected_version ?? null, ...(cleaned.note ? { note: cleaned.note } : {}), onGate: 'ask' });
            return r.ok ? ok(r.data) : failRefusal(r);
        });

    // ── aimeat_workspace_share ──
    mcp.registerTool('aimeat_workspace_share', { description: descriptionFor('aimeat_workspace_share'),
        inputSchema: zodShapeFor('aimeat_workspace_share'),
        annotations: annotationsFor('aimeat_workspace_share') },
        async ({ organism_id, ws, space, id, shared, access, password, until, ics_key }): Promise<TextResult> => {
            // services/workspace/share.ts: membership, the creator-or-admin rule, the merge, the end
            // dates and the HTML page default, the same code PUT /v1/organisms/:id/workspace/share runs.
            const input = shareBodyFromToolInput({ space, id, shared, access, password, until, ics_key });
            if ('error' in input) return toolError('INVALID_INPUT', input.error);
            const session = caller();
            // Opening it to anyone with the link asks the node's publish gate, as the PUT does; on an
            // ask the answer carries publish_request and the rest of the change is stored.
            const r = await setWorkspaceShareOp({ storage, config }, { sub: session.principal, owner: session.owner }, { orgId: organism_id, ws, body: input.body }, { caller: session });
            return r.ok ? ok(r.data) : toolError(r.code, r.message);
        });

    // ── aimeat_workspace_revert_to_draft ──
    mcp.registerTool('aimeat_workspace_revert_to_draft', { description: descriptionFor('aimeat_workspace_revert_to_draft'),
        inputSchema: zodShapeFor('aimeat_workspace_revert_to_draft'),
        annotations: annotationsFor('aimeat_workspace_revert_to_draft') },
        async ({ organism_id, ws, namespace: given, id }): Promise<TextResult> => {
            // A space's name is taken as well as its namespace, before the role check and the fence read it.
            const namespace = await resolveSpaceNamespace(storage, organism_id, ws, given);
            // A workspace workflow's record is changed through the workflow tools (workflow-space.ts).
            const heldWorkflow = workflowSpaceRefusal(namespace, 'reopen', id);
            if (heldWorkflow) return failRefusal(heldWorkflow);
            // The organism and the caller's role, read once: services/organism-read/member.ts, which
            // POST /v1/organisms/:id/revert asks too (requireMember). Being in the organism is not
            // the right to change its structure: the role then meets the meta.* rule. The role is
            // services/workspace/share.ts memberRoleOf: the owner's membership first, so an agent on
            // the organism's agent list whose owner is an active member keeps its owner's role
            // (attaching never narrows an agent, ruling 2026-11-13); an agent on the list whose owner
            // is not a member is a member and nothing more.
            const revertGate = await organismMemberGate(storage, organism_id, { sub: agentGaii, owner: ownerName });
            if (!revertGate.ok) return fail(revertGate.code === 'NOT_FOUND' ? 'Organism not found' : 'Not an active member of this organism');
            const revertRole = revertGate.role === 'creator' || revertGate.role === 'admin' || revertGate.role === 'member' ? revertGate.role : null;
            if (!revertRole || !canWriteNamespaceRule(revertRole, namespace)) {
                return fail('Admin/creator role required to reopen a meta.* record');
            }
            // Reopening WRITES a draft of the record: the fenced-space rule, as on the REST route.
            const revertFenced = await fencedToolError(organism_id, ws, namespace, id);
            if (revertFenced) return revertFenced;
            // Organism membership is not workspace access, and reverting COPIES the published
            // record's full value into a draft the caller then owns. Without this, an agent whose
            // owner holds no grant on this workspace reads its records one revert at a time, while
            // aimeat_workspace_read answers them "no access". Same gate as the REST door.
            if (!(await canReadWorkspace(storage, config, revertGate.organism, agentGaii, ownerName, ownerGhii, ws))) {
                return fail(`No access to workspace ${ws} — request access with aimeat_workspace_access.`);
            }
            // Reading is not writing: the draft write test, as on the REST route. A viewer reads the
            // record and does not write its draft. The act goes to the agent policy only when the
            // reopen can happen; when it cannot, that refusal is the answer and nothing is reopened.
            const revertCaller = opsCaller();
            const cannot = await H.reopenRefusal(organism_id, ws, namespace, id);
            const revertWrite = await checkOrganismNamespaceAccess({ storage, config },
                { principal: revertCaller.principal, owner: revertCaller.ownerName, roles: revertCaller.roles, scopes: revertCaller.scopes },
                `${wsRoot(organism_id, ws)}.${namespace}.${id}.draft`, 'write', undefined, cannot ? undefined : { act: 'write' });
            if (revertWrite) return failRefusal(revertWrite);
            const base = `${wsRoot(organism_id, ws)}.${namespace}.${id}`;
            if (cannot) return fail(cannot === 'DRAFT_EXISTS'
                ? `A draft already exists at ${base}.draft — edit it directly instead of reopening.`
                : `No published record at ${base}.latest or ${base} to reopen.`);
            // The same revertToDraft POST /v1/organisms/:id/revert calls: copy `.latest` (or the bare
            // key) into `.draft` and refuse to clobber a draft already in progress. The reopened draft
            // is owned by the member GHII rather than the calling agent's GAII — one owner per key, as
            // every other current-state write in this file. The REST door passes its raw session
            // identity here, which is why a web-reopened draft can land under an agent GAII.
            const result = await H.revertToDraft(organism_id, ws, namespace, id, ownerGhii);
            if (!result.ok) {
                if (result.code === 'UNDECLARED_SPACE') return failRefusal(result.refusal);
                return fail(result.code === 'DRAFT_EXISTS'
                    ? `A draft already exists at ${base}.draft — edit it directly instead of reopening.`
                    : `No published record at ${base}.latest or ${base} to reopen.`);
            }
            emitChange('organisms');
            return ok({ reopened: base });
        });

    // ── aimeat_workspace_update ──
    mcp.registerTool('aimeat_workspace_update', { description: descriptionFor('aimeat_workspace_update'),
        inputSchema: zodShapeFor('aimeat_workspace_update'),
        annotations: annotationsFor('aimeat_workspace_update') },
        async ({ organism_id, ws, name, readme, add_spaces, manifest, schemas, apps, member_changes, workflow_agent_model, agent_policy, expected_version }): Promise<TextResult> => {
            const role = await roleOf(organism_id);
            if (!role) return fail('You are not a member of this organism.');
            // Archived is read-only, and structure is exactly what it protects. The web door has
            // refused a rename, a manifest replacement, a new space or a repinned app inside an
            // archived organism since the archive shipped; this tool checked nothing, so the owner's
            // "this is finished" held on one surface.
            const archived = await archivedRefusal(storage, `organism.${organism_id}.w.${ws}.`);
            if (archived) return fail(archived);
            try {
                const addParsed = parseObj(add_spaces);
                const appsParsed = parseObj(apps);
                // The session rides along, read on this call: updateWorkspaceMeta refuses a change
                // to the list of extensions of a space an app closed to agents unless the session
                // covers organism:direct (services/place/fenced-space.ts). The same function, and so the
                // same refusal, as PUT /v1/organisms/:id/workspace.
                const session = caller();
                const result = await updateWorkspaceMeta(storage, config, {
                    orgId: organism_id, ws, callerOwner: ownerName,
                    isAdmin: role === 'admin' || role === 'creator', name, readme,
                    caller: { principal: session.principal, roles: session.roles, scopes: session.scopes },
                    addObjectTypes: Array.isArray(addParsed) ? addParsed as Array<Record<string, unknown>> : undefined,
                    manifest: parseObj(manifest) as Record<string, unknown> | undefined,
                    schemas: parseObj(schemas) as Record<string, Record<string, unknown>> | undefined,
                    apps: Array.isArray(appsParsed) ? appsParsed as Array<Record<string, unknown>> : undefined,
                    memberChanges: member_changes,
                    workflowAgentModel: workflow_agent_model,
                    agentPolicy: parseObj(agent_policy),
                    expectedVersion: expected_version,
                });
                emitChange('organisms');
                // A new name meets the detection rules written for workspaces (plan doc-mvdipuyqraas, L1.6).
                if (result.name) classifyContainerAfterWrite({ storage, config }, workspaceTarget(organism_id, ws), result.name);
                void updateOrganismStructure(storage, config, organism_id, { event: 'workspace updated', actor: writerGaii }).catch(err => { logger.warn('async: timeline best-effort', { error: String(err) }); });
                return ok(result);
            } catch (e) {
                // The refusal of a protected change is new on this tool and takes the toolError
                // shape, with the code the REST route answers; the older refusals keep their sentence.
                if (e instanceof WorkspaceMetaError && (e.code === 'ACCESS_DENIED' || e.code === 'VERSION_CONFLICT' || e.code === 'QUOTA_EXCEEDED'
                    || e.code === 'AGENT_APPROVAL_REQUIRED' || e.code === 'AGENT_APPROVAL_DECLINED')) return toolError(e.code, e.message);
                if (e instanceof WorkspaceMetaError) return fail(e.message);
                return withCaughtError(fail((e as Error).message || 'Update failed'), e);
            }
        });

    // ── aimeat_workspace_object_delete ──
    // The four ROW-space tools live in ./workspace-rows.ts — a pure extraction at the
    // max-file-lines boundary. They call services/workspace-rows/row-service.ts, which is what
    // the REST routes call too, so neither door can answer differently from the other.
    registerWorkspaceRowTools(mcp, { storage, config, agentGaii, writerGaii, scopes }, caller);
    // The two in-place DOCUMENT edits, extracted for the same reason and calling the same service
    // the REST routes call: services/workspace/operations/doc-edit.ts.
    registerWorkspaceDocumentTools(mcp, { storage, config }, caller);

    mcp.registerTool('aimeat_workspace_object_delete', { description: descriptionFor('aimeat_workspace_object_delete'),
        inputSchema: zodShapeFor('aimeat_workspace_object_delete'),
        annotations: annotationsFor('aimeat_workspace_object_delete') },
        async ({ organism_id, ws, namespace, id }): Promise<TextResult> => {
            const deny = await denyReason(organism_id); if (deny) return fail(deny);
            // A workspace workflow's record goes with its running copy, through the workflow tools (workflow-space.ts).
            // Asked of the space the name resolves to AND of the key the delete removes, read after the
            // workspace root, as the batch delete asks it (workflowKeyRefusal): a ws with a dot in it,
            // or a space's name given in place of its namespace, built a workflow record's key that the
            // first test did not see (F-f573d38502, coherence K2).
            const root = wsRoot(organism_id, ws);
            const base = `${root}.${namespace}.${id}`;
            const heldWorkflow = workflowSpaceRefusal(await resolveSpaceNamespace(storage, organism_id, ws, namespace), 'delete', id)
                ?? workflowKeyRefusal(base, 'delete', id);
            if (heldWorkflow) return failRefusal(heldWorkflow);
            // Removing a record is a write: the workspace's creator, an organism manager, or a member
            // holding the creator's contributor role (services/place/namespace-access.ts), the rule
            // aimeat_workspace_write and DELETE /v1/memory/:key ask. Organism membership alone let a
            // member whose role was revoked, or a viewer, delete records over this tool.
            const delCaller = opsCaller();
            const delWrite = await checkOrganismNamespaceAccess({ storage, config },
                { principal: delCaller.principal, owner: delCaller.ownerName, roles: delCaller.roles, scopes: delCaller.scopes }, base, 'write');
            if (delWrite) {
                return toolError(delWrite.code, delWrite.code === 'CONSENT_REQUIRED'
                    ? 'You do not hold the contributor role in this workspace, so you cannot delete its records. Request it with aimeat_workspace_access(action:"request") and wait for the workspace\'s creator to approve.'
                    : delWrite.message);
            }
            // The delete below removes the owner's rows of the record as well as the agent's own
            // (deleteWorkspaceInstance, same-owner), so the fenced-space rule is asked first.
            const deleteFenced = await fencedToolError(organism_id, ws, namespace, id, true);
            if (deleteFenced) return deleteFenced;
            // TARGET-009 S1/S3: an append-only namespace (manifest create_only) refuses record
            // deletion on every path — existing events can never be erased.
            const delGuard = await checkDeleteGuard(`${base}.latest`, storage);
            if (!delGuard.valid) return fail('Delete refused: ' + (delGuard.errors?.[0]?.message ?? 'append-only namespace'));
            // Nothing to delete is the answer before the team gate below, so no lead is asked about it.
            // A manager also removes the copies the organism holds (services/workspace/place-held.ts).
            const placeManager = await managesPlaceHeld(storage, organism_id, ws, delCaller.ownerName);
            if (!(await workspaceInstanceHasRows(storage, { base, callerGhii: ownerGhii, manager: placeManager }))) {
                return fail(`Nothing to delete at ${base} (no record/draft/latest/version).`);
            }
            // An AI's delete in a team's workspaces waits for a lead (services/team-record/action-gate.ts, T7).
            const held = await teamDeleteGate({ storage, config }, caller(), [base]);
            if (held) return toolError(held.code, held.message);
            // The whole instance — the bare key plus `.draft` / `.latest` / every `.version.N`, own
            // and same-owner only — through services/workspace/write.ts, which is the predicate the
            // batched REST delete applies too.
            // The delete tells the workspace's live domain itself (services/workspace/write.ts).
            const deleted = await deleteWorkspaceInstance(storage, {
                base, callerGhii: ownerGhii, manager: placeManager,
                by: { reader: readerForAgent({ storage, config }, agentGaii), config },
            });
            if (deleted === 0) return fail(`Nothing to delete at ${base} (no record/draft/latest/version).`);
            // What the delete takes with it, the one function the batch delete runs too
            // (services/workspace/records-delete-op.ts afterRecordsGone): the document's shared
            // fingerprint and risk marks once no published copy is left, and its id in the section
            // index, written into the index that counts, once no copy of it is left under anyone.
            await afterRecordsGone({ storage, config }, caller().principalView,
                { orgId: organism_id, ws, namespace, ids: [id] });
            emitChange('organisms');
            // The structure history records creates and publishes; without this it silently skipped an
            // agent's deletes, so a shrinking workspace had no recorded cause.
            void updateOrganismStructure(storage, config, organism_id, { event: `deleted record ${namespace}.${id}`, actor: writerGaii }).catch(err => { logger.warn('object_delete: timeline best-effort', { error: String(err) }); });
            return ok({ deleted: base, keys: deleted });
        });

    // ── aimeat_workspace_create ──
    // Extracted to workspace-create.ts (max-file-lines); registered here to preserve tool order.
    registerWorkspaceCreateTool(mcp, storage, config, { ownerName, ownerGhii, writerGaii, ok, fail,
        denyReason, parseObj });

    // ── aimeat_workspace_access + the member-role tools (member_grant, member_revoke, members) ──
    // Extracted to workspace-members.ts — access is the REQUEST half of the same membership
    // concern the grant tools serve. Registered here to preserve tool order.

    registerWorkspaceMemberTools(mcp, storage, config, { ownerName, ownerGhii, ok, fail, denyReason,
        wsManager, setWsRole, revokeWsRole, findWsEntry, roleOf, agentGaii });

    // ── aimeat_workspace_space_add / _sections_set / _suggestions ── a member's change to a
    // workspace, and a manager's decision on a member's suggestion. ./workspace-member-changes.ts,
    // calling the services the REST routes call.
    registerWorkspaceMemberChangeTools(mcp, { storage, config }, caller);

    // ── aimeat_workspace_follow / _follows ── the person hears when a document changes. ./workspace-follow.ts.
    registerWorkspaceFollowTools(mcp, { storage, config }, caller);

    // ── aimeat_workspace_transfer ── (workspace export/import as a base64 ZIP)
    // Extracted to workspace-transfer.ts; registered here to preserve tool order.
    registerWorkspaceTransferTool(mcp, storage, config, { ownerName, ownerGhii, agentGaii, caller, ok, fail, denyReason, findWsEntry, roleOf });
}
