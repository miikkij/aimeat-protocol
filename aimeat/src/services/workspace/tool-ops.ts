/**
 * @file src/services/workspace/tool-ops.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three workspace operations an agent performs most — read the index or open
 *   records, write a draft, publish a draft — as plain functions that take a CALLER and return a
 *   verdict, so more than one door can perform them without carrying its own copy.
 *
 *   WHY THIS FILE EXISTS. These three lived as the bodies of aimeat_workspace_read, _write and
 *   _publish in src/mcp/workspaces.ts, which is a fine place for a tool's name and parameters and
 *   the wrong place for the work: the sandbox (`ctx.workspace`, services/extension/internal/workspace.ts)
 *   needed to do exactly what the tools do, as the caller, with every refusal the tools make. A
 *   second copy in the sandbox would have been the fourth surface with its own idea of who may
 *   write a workspace record. So the bodies moved here, unchanged in what they check and in what
 *   they say, and the tools call them.
 *
 *   The shape of a verdict is deliberate: `{ ok: true, data }` or `{ ok: false, status, code,
 *   message }`. The MCP door renders the message as text (its callers never saw a code); the
 *   sandbox throws `CODE: message` and its route answers with the status. The messages are the ones
 *   the tools always produced, so an agent that learned them keeps recognising them.
 * @structure
 *   - WorkspaceOpsCaller / workspaceCallerOf() — who is asking, in the terms the rules decide on
 *   - readWorkspaceOp() — the index (titles, no bodies) or the full values of named ids
 *   - writeWorkspaceDraftsOp() — one draft or a batch, resolved and validated before any write
 *   - publishWorkspaceOp() — the same publishDraft POST /v1/organisms/:id/publish calls
 *   - publishRecordsBatchOp() — publish up to 1000 records of one namespace in one bulk write
 *   - deleteRecordsBatchOp() — put up to 2000 record families the caller owns in the bin, in one batch
 * @usage
 *   const caller = workspaceCallerOf({ principal: agentGaii, ownerName, roles: ['agent'] }, config);
 *   const r = await readWorkspaceOp({ storage, config }, caller, { organismId, ws });
 *   if (!r.ok) return fail(r.message);
 * @version-history
 *   2026-12-30 — readManifestTypes reads the manifest copies people and agents hold (place/manifest-copies.ts;
 *     security review portion 98). A value sent as JSON text is read down to JSON_MAX_DEPTH levels.
 *   2026-12-26 — The room of a write is asked with its key (services/quota/room.ts; change-prover).
 *   2026-12-25 — A draft write and a publish of an archived record answer 409 ARCHIVED whoever holds the
 *     archived copy (security review portion 59, coherence C1).
 *   2026-12-24 — A read that the place's permission to use AI refuses answers AI_NOT_ALLOWED with the reason, not "no manifest".
 *   2026-12-23 — An item opened beside its draft has `draft_content_risk` only when the draft is marked,
 *     held or not completely checked (security review portion 41).
 *   2026-12-23 — The index names an entry held from an AI reader by its id, with `held` and no title, and
 *     `q` does not find it by its title (content/risk-titles.ts; security review portion 41).
 *   2026-12-23 — writeWorkspaceDraftsOp refuses a held item written back without its words (409
 *     CONTENT_HELD, the whole batch), and never stores the read's `_contentRisk` (content-risk/risk-echo.ts;
 *     security review portion 41).
 *   2026-12-23 — A draft opened beside its published copy carries its own content risk marks
 *     (`draft_content_risk`), and a held draft is left out: only the published copy was asked, so another
 *     member's draft reached an AI with no mark and no hold (security review portion 41).
 *   2026-12-23 — publishWorkspaceOp takes `expectDraft`, the draft the caller checked; another one answers 409
 *     DRAFT_CHANGED (security review portion 40, F-7bcc39bd37).
 *   2026-12-23 — A record an open share serves to anyone names the label it owes in the MCP read, as in
 *     the REST read (security review portion 38, coherence C1).
 *   2026-12-24 — readWorkspaceOp answers with a record's `.latest` before its copy from before versions
 *     (the key without a suffix), whatever their version numbers. The two were compared by version, so a
 *     record with 45 old writes hid every publish made after versions began.
 *   2026-12-22 — A draft write takes its room before it lands (services/quota/room.ts).
 *   2026-12-14 — publishWorkspaceOp takes `onGate: 'ask'` (the node MCP tool only): with the publish
 *     review gate on it files the approval POST /v1/organisms/:id/publish files
 *     (services/workspace/operations/publish-approval.ts), or answers the same actor's pending one for the same
 *     draft, and refuses with 409 PUBLISH_APPROVAL_REQUIRED naming it. Without it the answer is still
 *     409 GATE_ENABLED.
 *   2026-12-08 — The read's `rules` carries workflow_agent_model beside member_changes (meta.ts).
 *   2026-12-07 — publishWorkspaceOp takes `note`, the requester's note to the approver, for the
 *     approval the agent policy files (wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   2026-12-06 — publishWorkspaceOp names the publish to the agent policy only when there is a draft, and
 *     answers no draft with 404 NOT_FOUND after the access refusal, so no approval is filed for a publish
 *     with nothing to publish (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   2026-12-06 — publishRecordsBatchOp and its types moved to ./records-publish-op.ts (max-file-lines),
 *     re-exported here; no behaviour change.
 *   2026-12-05 — A publish and a batch publish refuse a workspace workflow's record and name the workflow route (workflow-space.ts): published here, the record changed and nothing started.
 *   2026-12-03 — A draft write, a publish and a batch publish meet the organism's and the workspace's
 *     agent policy (services/place/agent-policy.ts): an agent's act the policy holds waits for a
 *     person; the read answers the policy the agent works under (`agent_policy`).
 *   2026-11-25 — The bounded read stops at the setting mcp.tool_answer_chars (models/answer-budget.ts).
 *   2026-11-21 — The content risk read is given each record's writer from its provenance, so a
 *     document the reader's own person wrote is not checked (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   2026-11-21 — A batch open names `ambiguous`: an id asked without `space` that records of more than
 *     one space carry, with the spaces and the one that answered (the first, as before).
 *   2026-11-24 — readWorkspaceOp takes `bounded`, the read of a caller whose answer has a size limit:
 *     the index answers one page per space with `page.more` and a next_cursor (./read-page.ts), `q`
 *     filters by title and id, and a batch-open stops at the tool answer budget and names the rest
 *     in `not_opened`. An index of 1040 records was 249 000 characters. Without `bounded` the read
 *     is whole, as before.
 *   2026-11-21 — readWorkspaceOp's index carries manifest_version, the stored manifest's version that
 *     aimeat_workspace_update takes back as expected_version.
 *   2026-11-21 — readWorkspaceOp's opened items carry content_risk to an AI reader, and a held item's
 *     value and draft are left out (services/content/risk-read.ts).
 *   2026-11-20 — readWorkspaceOp's index carries the organism's and the workspace's directive for a
 *     member (services/place/directives.ts); a batch open does not, so it reads only what it opens.
 *   2026-11-20 — readWorkspaceOp records each record it opens by id for the value signals (services/value/signal-buffer.ts).
 *   2026-11-13 — readWorkspaceOp takes `archived` ('only' reads the archived content alone), as
 *     GET /v1/organisms/:id/workspace does (structure programme 2026-11, unit 3b).
 *   2026-11-10 — writeWorkspaceDraftsOp passes the organism rule's refusal through (status, code,
 *     reason). It answered every refusal with "You are not approved to write to this workspace. Request
 *     access...", which sent the organism creator's own agent to request access to its own workspace.
 *   2026-11-08 — readWorkspaceOp lists no record the node keeps under the workspace root (the share
 *     record, an access request, a fingerprint) as a row of a space a manifest declares over it
 *     (secaudit2026nov08 round 14).
 *   2026-11-04 — readWorkspaceOp's batch-open reads the workspace's rows without values and the values
 *     of the records it opens only, and their provenance only; both modes answer `truncated: true` when
 *     the workspace holds more rows than one read loads (codebase analysis 2026-11-03, item C7).
 *   2026-10-31 — readWorkspaceOp reads each record's role from the end of its key (recordAt), skips a
 *     key of a longer namespace and makes no empty slot, so one record id with a dot no longer makes
 *     the index answer 500 to every member (secaudit2026oct31w2 round 10, f-2026-10-23-dotted-id-breaks-index).
 *   2026-10-30 — A document's embedded images are bound by the writer's principal, as linked files are.
 *   2026-10-30 — writeWorkspaceOp binds every file a landed value links with /v1/pub, and the writer
 *     controls, to the workspace (services/record/record-files.ts; Jouni, 2026-10-30).
 *   2026-10-24 — publishWorkspaceOp, and publishRecordsBatchOp with draft ids in a workspace, ask the
 *     organism rule's write test with the draft's key, so a viewer or a member with no grant does not
 *     publish another member's draft (secaudit2026oct22, publish-draft-without-workspace-write-role).
 *   2026-10-18 — A draft write tells the workspace's live domain (services/event-bus.ts
 *     emitWorkspaceChange); a publish tells it through emitMemoryWritten.
 *   2026-10-18 — publishWorkspaceOp and publishRecordsBatchOp take a space by its name as well as its
 *     namespace (resolveSpaceNamespace), as the write op does, before the role check and the fence.
 *   2026-10-16 — An HTML page (a document value with `html`) is checked and given its text before the
 *     schema reads it (services/page/html-page.ts normalizeHtmlPageValue); the index marks a page `kind:
 *     'html'`, the day it was last opened and whether it went `stale` (services/workspace-opened.ts).
 *     deleteRecordsBatchOp moved to ./workspace-records-delete-op.ts (max-file-lines), re-exported.
 *   2026-10-16 — The per-item organism rule in writeWorkspaceDraftsOp carries the caller's extension
 *     marker, so the named extension's draft write passes the fenced-space rule again; the 2026-10-15
 *     check left it out and refused every ctx.workspace.write into a fenced space (found while
 *     verifying QA audit D2-05).
 *   2026-10-15 — writeWorkspaceDraftsOp asks the organism rule for each item's real key, so the meta rule
 *     applies to a draft as it does to POST /v1/memory (feature-list audit 61).
 *   v1.11.1 — 2026-10-13 — The organism namespace rule is asked with the caller's scopes, which the
 *     fenced-space rule reads (a session that covers organism:direct writes directly; ruled 2026-10-13).
 *   v1.11.0 — 2026-10-13 — The draft write, the publish, the batch publish (direct values and draft
 *     ids) and the batch delete ask the fenced-space rule (services/place/fenced-space.ts) with each
 *     record's real key before anything is validated or written: a record space that names
 *     extensions takes an agent's write only through one of them (ruled by the developer on
 *     2026-10-13, after an agent wrote records into an app's spaces past the app's own tool). The
 *     caller, the verdict types, workspaceCallerOf and the membership checks moved to
 *     ./workspace-ops-caller.ts (max-file-lines), a pure move, and are re-exported.
 *   v1.10.0 — 2026-10-12 — deleteRecordsBatchOp puts the rows in the bin (storage.bulkBinMemory); it removed
 *     them for good (ruling decision-4-0-0-siivouksen-23-avointa-p-t-st-suositusten-mukaan, item 9).
 *   v1.9.0 — 2026-10-08 — publishRecordsBatchOp records provenance for every direct value through
 *     services/workspace-direct-provenance.ts: a record's own declaration or id, else the default
 *     stamp for the writer; only the sandbox was stamped (aiprov E3). A document's record describes its
 *     markdown in the draft write as well (aiprov E13). instanceFromKey moved to
 *     ./workspace-record-key.ts (max-file-lines) and is re-exported.
 *   v1.8.2 — 2026-10-08 — A record's provenance states its medium (mediaKindOfValue: text or data).
 *   v1.8.1 — 2026-10-06 — The caller carries the session's scopes; a declaration the session may not
 *     make is refused 403 SCOPE_DENIED before any write (secaudit 2026-10 last items, F2).
 *   v1.8.0 — 2026-10-06 — publishRecordsBatchOp and deleteRecordsBatchOp: the bodies of the batch
 *     publish route (routes/organisms/gates.ts) and the batch delete route
 *     (routes/organisms/workspace-ops.ts), moved here so ctx.workspace.publishRecords and
 *     deleteRecords run them too. New on the way: `dryRun`, `createOnly`, an expected version held in
 *     every space, a repeated id refused, a record without an id or with an unknown visibility named
 *     in `results` where the route skipped it, a node provenance stamp per record when the caller is
 *     an extension, and direct values checked by checkOrganismNamespaceAccess as a draft write is
 *     (the route had skipped the contributor grant). Wish bulk-records-for-ai, 2026-10-06.
 *   v1.7.0 — 2026-09-29 — TARGET-082 review: readWorkspaceOp tells an AI which records carry a
 *     warning classification: `classification_warning` on each index entry and opened item, and
 *     `classification_warnings` over the whole read (the manifest and meta records included).
 *   v1.6.0 — 2026-09-29 — readWorkspaceOp takes a classification reader and loads through
 *     services/workspace-content.ts, the loader the REST read uses (TARGET-082). The read is decided
 *     by decideWorkspaceRead, so this operation now also refuses an agent the organism does not list
 *     and lets an organism manager read every workspace, as the REST read always did.
 *   v1.5.2 — 2026-09-26 — workspaceCallerOf takes the owner name from the door, always; it no longer
 *     cuts one from the principal itself (secaudit 2026-09, F-1).
 *   v1.5.1 — 2026-09-26 — The held provenance record is stored through storeHeldProvenance, the one
 *     call every compare-and-swap door now makes once its write lands (secaudit 2026-09, N2).
 *   v1.5.0 — 2026-09-25 — A draft written with `section` is filed through the member change door
 *     (services/workspace-member-changes.ts fileDocumentInSection): into the section index that counts,
 *     or as a suggestion when the workspace asks its members to suggest. Each item says how its filing
 *     ended in `section_filing`. The index read carries the workspace's rule as `rules` and each
 *     document space's section index as `sections`.
 *   v1.4.0 — 2026-09-24 — readWorkspaceOp gates on, and answers with, the copies of the manifest and
 *     apps records that count (services/workspace-meta.ts), not the first copy the scan returned.
 *   v1.3.2 — 2026-09-24 — A draft's provenance record is stored only once the draft lands: built and
 *     held before the write, stored by writeWorkspaceRecord's onLanded. It was stored before the
 *     compare-and-swap, so every write that lost the swap left a record about bytes never stored.
 *   v1.3.1 — 2026-09-24 — A document's embedded files are scoped to the workspace right after its
 *     draft lands, no longer before the write loop (2c0639ff342e). The compare-and-swap inside that
 *     loop is a refusal too, so a write that lost it answered 409 VERSION_CONFLICT with nothing
 *     written and the files already readable by every member.
 *   v1.3.0 — 2026-09-19 — A batch-open takes a record's FULL memory key as well as its instance id.
 *     aimeat_discover names a workspace record by its key, and a cold agent handed that to `ids`
 *     in three measured runs of three: it was answered `missing`, read the index and asked again,
 *     two calls a run on the hand-off between two tools. The key resolves only inside the
 *     workspace being read; anything else is missing under the name it was asked by.
 *   v1.2.0 — 2026-09-13 — UNDECLARED_SPACE is a refusal on both operations, decided by the developer
 *     on 2026-09-13. The draft write answers 422 UNDECLARED_SPACE from the shared decision
 *     (workspace-write-items.ts undeclaredSpaceRefusal) with the same message POST /v1/memory sends,
 *     where it answered 400 INVALID_INPUT with a sentence of its own; the space is resolved against
 *     every copy of the manifest, as the memory door resolves it. The publish passes publishDraft's
 *     refusal through, and no longer carries a warning.
 *   v1.1.0 — 2026-09-13 — publishWorkspaceOp carries publishDraft's UNDECLARED_SPACE warning as
 *     `warnings`, as POST /v1/organisms/:id/publish does.
 *   v1.0.0 — 2026-09-05 — Extracted from src/mcp/workspaces.ts (a pure move of the three tool
 *     bodies) so ctx.workspace in the extension sandbox calls the same functions the tools call.
 *     Two additions the tools do not use yet: `ifVersion` on a single-record draft write (the
 *     compare-and-swap services/workspace-write.ts already offered) and `_draftVersion` on an
 *     opened record, which is what a script needs to swap against.
 */
import { recordValueRead } from '../value/signal-buffer.js';
import type { Storage, MemoryRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import { canWriteNamespaceRule, readOrganismConfig, fresherRec } from '../place/record-helpers.js';
import { createOrganismGate } from './operations/gate.js';
import type { DraftBinding } from '../place/draft-binding.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { agentPolicyFields } from '../place/agent-policy.js';
import { filePublishApproval, publishGateOf } from './operations/publish-approval.js';
import { workspaceRowIndex } from '../workspace-rows/row-service.js';
import type { RowObjectType } from '../place/row-space.js';
import { archivedRefusal, checkWorkspaceWriteLimits } from './operations/write-guards.js';
import { archivedRecords, isRecordArchived, recordBaseOf, RECORD_ARCHIVED } from '../archive-record/state.js';
import { memoryRoom, reserveRoom, valueBytesOf } from '../quota/room.js';
import { validateMemoryWrite } from '../schema-validator.js';
import { entryTitle } from '../structure/overview.js';
import {
  readWorkspaceSchemas, normalizeMemberChangeRule, DEFAULT_MEMBER_CHANGE_RULE, normalizeWorkflowAgentModelRule, DEFAULT_WORKFLOW_AGENT_MODEL_RULE,
} from './meta.js';
import { isMemoryBackedSpace, type WorkspaceMetaReader } from '../place/meta-read.js';
import { manifestCopies, manifestSpaces } from '../place/manifest-copies.js';
import { loadWorkspaceContent } from '../workspace-read/content.js';
import type { ContentReader } from '../classification/reader.js';
import { warningFieldSnake } from '../classification-answer/exits.js';
import { readStoredSections } from './operations/sections.js';
import { emitChange, emitWorkspaceChange } from '../event-bus.js';
import { updateOrganismStructure } from '../structure/snapshot.js';
import { normalizeDocValueImages, scopeDocImagesToWorkspace } from '../record/doc-images.js';
import { scopeRecordFilesToWorkspace } from '../record/record-files.js';
import { normalizeWriteItems, resolveWriteItem, resolveSpaceNamespace, type ResolvedWriteItem } from './write-items.js';
import { workflowSpaceRefusal } from '../place/workflow-space.js';
import { writeWorkspaceRecord } from './write.js';
import { findWorkspaceRecord } from '../place/find-record.js';
import { fileDocumentInSection, isRefusal } from './member-changes.js';
import { writeProvenanceEcho, readProvenanceMany } from '../ai/provenance-result.js';
import { sharedPublishedProvenanceIds } from './shared-provenance.js';
import { provenanceForWrite, provenanceDeclarationRefusal, stampAutonomousOutput, storeHeldProvenance, type DeclaredProvenance } from '../ai-provenance/provenance.js';
import { mediaKindOfValue, type AiProvenanceLevel, type AiProvenanceMethod } from '../../models/ai-provenance-schemas.js';
import { memoryContentBytes, documentContentBytes } from '../../utils/memory-content.js';
import { instanceFromKey, recordRowAt, isNodeReservedWorkspaceKey } from '../place/record-key.js';
import { logger } from '../../utils/logger.js';
import { deeperThan } from '../../utils/json-depth.js';
import { barredByPermission } from '../../utils/request-context.js';
import { normalizeHtmlPageValue, isHtmlPageValue, schemaViewOfDocument } from '../page/html-page.js';
import { recordRiskItem, riskForRead, riskReaderOf, withRisk } from '../content/risk-read.js';
import { heldEchoRefusal, withoutRiskMark } from '../content-risk/risk-echo.js';
import { heldRecords } from '../content/risk-titles.js';
import { isPageStale } from './operations/opened.js';
import { directiveFields } from '../place/directives.js';
import { pageIndex, pageLimitOf, decodeCursor, type BoundedRead } from './internal/read-page.js';
import { toolAnswerBudgetChars } from '../../models/answer-budget.js';

/** What the index says of a page's life: an HTML page's kind, the day it was last opened, and whether it went stale. */
const pageLifeOf = (cur: MemoryRecord, lastOpened: string | undefined): Record<string, unknown> => ({
    ...(isHtmlPageValue(cur.value) ? { kind: 'html' } : {}),
    ...(lastOpened ? { last_opened: lastOpened } : {}),
    ...(isPageStale(lastOpened, cur.updatedAt) ? { stale: true } : {}),
});
import {
  denyReason, memberRoleOf, fencedOpRefusal, type WorkspaceOpsDeps, type WorkspaceOpsCaller,
  type WorkspaceOpResult,
} from './ops-caller.js';
import { refuse } from '../place/op-refusal.js';

type ObjType = { name: string; namespace?: string; backing?: string; mode?: string; kind?: string; versioned?: boolean; create_only?: boolean; maxVersions?: number };
type Manifest = { objectTypes?: ObjType[] } & Record<string, unknown>;

// The caller, the verdict types, workspaceCallerOf and the membership checks moved to
// ./workspace-ops-caller.ts (max-file-lines) and are re-exported for their importers.
export { workspaceCallerOf, type WorkspaceOpsDeps, type WorkspaceOpsCaller, type WorkspaceOpResult } from './ops-caller.js';
export type { WorkspaceOpRefusal } from '../place/op-refusal.js';

const wsRoot = (orgId: string, ws: string) => `organism.${orgId}.w.${ws}`;

/**
 * The spaces a write may resolve against: the objectTypes of EVERY copy of the manifest, in scan
 * order. A key is unique per owner, so a workspace can hold more than one manifest, and a space any of
 * them declares is declared. The memory door decides on the same union (readPublishSpace), so the two
 * doors cannot disagree about one write.
 */
async function readManifestTypes(storage: Storage, orgId: string, ws: string): Promise<ObjType[]> {
    // Archived copies too: an archived workspace is refused below as ARCHIVED, which is the truth,
    // rather than here as a workspace that declares nothing.
    const copies = await manifestCopies(storage, `${wsRoot(orgId, ws)}.meta.manifest`, { archived: 'include' });
    return copies.flatMap(r => manifestSpaces<ObjType>(r.value));
}

/** A draft value should be an object; tolerate a JSON string (not one nested past the node's limit), then stamp the instance id. */
function coerceValue(value: unknown, id: string): unknown {
    let v = value;
    // eslint-disable-next-line aimeat/no-silent-catch -- leave as string → schema rejects clearly
    if (typeof v === 'string') { try { const p = JSON.parse(v); if (p && typeof p === 'object' && !deeperThan(p)) v = p; } catch { /* leave as string → schema rejects clearly */ } }
    return (v && typeof v === 'object' && !Array.isArray(v)) ? { ...(v as Record<string, unknown>), id } : v;
}

export interface ReadWorkspaceArgs {
    organismId: string; ws: string;
    /** Batch-open: the FULL value of only these ids. Omit for the index. */
    ids?: string[];
    /** With `ids`: restrict to this space (name or namespace). */
    space?: string;
    includeArchived?: boolean;
    /** 'only': the archived content alone, as GET /v1/organisms/:id/workspace?archived=only reads it.
     *  Wins over includeArchived. */
    archived?: 'only' | 'include';
    /** The classification reader (TARGET-082): the loader takes one, so no read skips the check. */
    reader: ContentReader;
    /**
     * The read of a caller whose answer has a size limit: an AI over MCP, and the connector's route.
     * The index then answers one page per space (./read-page.ts), and a batch-open stops at the tool
     * answer budget and names the ids it left in `not_opened`. Absent, the read is whole, as the
     * extension sandbox's ctx.workspace and a page of the web app read it.
     */
    bounded?: BoundedRead;
}

// instanceFromKey moved to ./workspace-record-key.ts (max-file-lines), re-exported for its importers.
export { instanceFromKey } from '../place/record-key.js';

/**
 * Two modes, one function. DEFAULT (no `ids`) → the INDEX: per space, every instance's id + title +
 * updated + version + byte-size, no bodies, plus the manifest, the pinned apps and the locked
 * schemas. BATCH-OPEN (`ids`) → the full value of only those instances. Authorization is at the
 * workspace level: whoever may read the manifest sees all of its content, whoever wrote it.
 */
export async function readWorkspaceOp(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, args: ReadWorkspaceArgs,
): Promise<WorkspaceOpResult<Record<string, unknown>>> {
    const { storage, config } = deps;
    const { organismId, ws, ids, space, bounded } = args;
    const root = wsRoot(organismId, ws);
    // A page is asked for before anything is loaded: a cursor names a position in ONE space.
    const cursorAt = bounded?.cursor ? decodeCursor(bounded.cursor) : undefined;
    if (bounded?.cursor && !cursorAt) return refuse(400, 'INVALID_INPUT', '`cursor` is not a next_cursor this read gave. Read the index again and pass the next_cursor of the space you are paging.');
    if (cursorAt && !space) return refuse(400, 'INVALID_INPUT', 'A `cursor` continues one space: pass `space` with it, the space whose next_cursor this is.');
    // The one loader (services/workspace-read/content.ts): it loads, decides the read with
    // decideWorkspaceRead, and passes the classification reader. The manifest decision is made with
    // the owner GHII, as this operation always has, so a grant naming the owner works for their agent.
    // A batch-open loads the rows without their values and reads the values of the records it opens
    // (got.hydrate); the index shows a title and a size per record, which come from every value.
    const opening = !!(ids && ids.length);
    const got = await loadWorkspaceContent(deps, args.reader,
        { sub: caller.principal, ownerName: caller.ownerName, accessorGaii: caller.ownerGhii },
        { organismId, ws, archived: args.archived ?? (args.includeArchived ? 'include' : undefined), valuesOnDemand: opening });
    if (!got.ok) return refuse(got.status, got.code, got.message);
    const { items } = got;
    // The meta records are the copies that count (services/workspace/meta.ts), for the gate and the answer.
    const metaReader = got.meta as WorkspaceMetaReader;
    const manRec = got.manRec;
    // The place's permission to use AI keeps the whole workspace from this reader: the refusal says so.
    const barred = manRec ? undefined : barredByPermission()?.find(n => n.organism_id === organismId);
    if (barred) return refuse(403, 'AI_NOT_ALLOWED', barred.says);
    if (!manRec) return refuse(404, 'NOT_FOUND', `No manifest at ${root}.meta.manifest — empty workspace, wrong ws id, or no access (request access with aimeat_workspace_access).`);
    const manifest = manRec.value as Manifest;

    // `latest` is the published copy a reader gets. `bare` is the copy from before versions, whose
    // version counts every write it had, so it is never compared with a `.latest` by version: it is the
    // published copy only when there is no `.latest` (the browser read's rule, routes/organisms/workspace-read.ts).
    type Slot = { latest?: MemoryRecord; bare?: MemoryRecord; draft?: MemoryRecord };
    const spaces = new Map<string, { ot: ObjType; inst: Map<string, Slot> }>();
    const nsPrefixes = (manifest.objectTypes ?? []).filter(ot => ot.namespace).map(ot => `${root}.${ot.namespace}.`);
    for (const ot of manifest.objectTypes ?? []) {
        if (!ot.namespace || !isMemoryBackedSpace(ot)) continue;
        const nsPrefix = `${root}.${ot.namespace}.`;
        // A key of a space whose namespace begins with this one belongs to that space.
        const longer = nsPrefixes.filter(p => p.length > nsPrefix.length && p.startsWith(nsPrefix));
        const inst = new Map<string, Slot>();
        for (const r of items) {
            if (!r.key.startsWith(nsPrefix) || longer.some(p => r.key.startsWith(p))) continue;
            // The share record, an access request, a fingerprint: the node's own, never a row.
            if (isNodeReservedWorkspaceKey(r.key)) continue;
            // The role is read from the END of the key, as the write guard reads it, so an id with a
            // dot in it is one record under its whole id. Split from the front, `v1.2.draft` was record
            // `v1` with a role nothing set, an empty slot that made the whole index answer 500 for
            // every member (secaudit2026oct31w2 round 10, f-2026-10-23-dotted-id-breaks-index).
            const at = recordRowAt(r.key.slice(nsPrefix.length));
            if (!at || at.copy === 'version') continue;
            const slot = inst.get(at.id) ?? {};
            slot[at.copy] = fresherRec(slot[at.copy], r);
            inst.set(at.id, slot);
        }
        for (const slot of inst.values()) slot.latest ??= slot.bare;
        spaces.set(ot.name, { ot, inst });
    }
    const byteLen = (v: unknown): number => (typeof v === 'string' ? v.length : JSON.stringify(v ?? null).length);

    if (opening) {
        const scoped = space ? [...spaces.values()].filter(s => s.ot.name === space || s.ot.namespace === space) : [...spaces.values()];
        // Which slot each asked id names, in the order asked; then the values of those slots only.
        const asks: Array<{ asked: string; hit?: { name: string; id: string; slot: Slot } }> = [];
        // An id that more than one space holds, asked without a space: the first space answers, as it
        // always has, and the answer names the others (appdev pitfall data/workspace-read-ids-needs-space).
        const ambiguous: Array<{ id: string; spaces: string[]; answered_from: string }> = [];
        for (const asked of new Set(ids!.map(String))) {
            // aimeat_discover names a workspace record by its FULL memory key, and an agent hands
            // that on as it got it. Inside THIS workspace the key says which space and which
            // instance; a key from anywhere else matches no prefix here and stays missing.
            const named = instanceFromKey(root, scoped.map(s => s.ot.namespace as string), asked);
            const id = named?.instance ?? asked;
            const holders = (named ? scoped.filter(x => x.ot.namespace === named.namespace) : scoped)
                .filter(x => { const slot = x.inst.get(id); return !!(slot && (slot.latest ?? slot.draft)); });
            const s = holders[0];
            if (holders.length > 1) ambiguous.push({ id, spaces: holders.map(h => h.ot.name), answered_from: s.ot.name });
            asks.push({ asked, ...(s ? { hit: { name: s.ot.name, id, slot: s.inst.get(id)! } } : {}) });
        }
        const opened = await got.hydrate(asks.flatMap(a => (a.hit ? [a.hit.slot.latest, a.hit.slot.draft].filter((r): r is MemoryRecord => !!r) : [])));
        const whole = new Map(opened.map(r => [`${r.ownerGaii}\u0000${r.key}`, r]));
        const wholeOf = (r: MemoryRecord | undefined) => (r ? whole.get(`${r.ownerGaii}\u0000${r.key}`) : undefined);
        // What an open share serves to anyone owes its label here too, as the REST read decides it.
        const provFor = await readProvenanceMany(storage, config, opened.map(r => r.aiProvenanceId), {
            alsoPublic: await sharedPublishedProvenanceIds(storage, config, organismId, ws, manifest as Record<string, unknown>, opened),
        });
        const found: Array<Record<string, unknown>> = [];
        const missing: string[] = [];
        const shown: MemoryRecord[] = [];
        /** The draft answered beside a published copy, for each entry of `found`; its words are its author's. */
        const draftOf: Array<MemoryRecord | undefined> = [];
        // A bounded read opens records in the order asked until the answer reaches the tool answer
        // budget, and names the rest: 60 records asked in one call answered with 171 000 characters
        // (2026-11-24). The first record is always opened, whatever its size.
        const notOpened: string[] = [];
        /** The id asked for, for each entry of `found` and `shown`. */
        const askedOf: string[] = [];
        let chars = 0;
        // What the items may take: the budget less the ids themselves, which the answer may have to
        // list again in `not_opened`, and the fields around the items.
        const itemBudget = Math.max(toolAnswerBudgetChars(config) - JSON.stringify(asks.map(a => a.asked)).length - 800, 4000);
        for (const { asked, hit } of asks) {
            const latest = wholeOf(hit?.slot.latest);
            const draft = wholeOf(hit?.slot.draft);
            const cur = latest ?? draft;
            if (!hit || !cur) { missing.push(asked); continue; }
            const item = {
                space: hit.name, id: hit.id, value: cur.value,
                published: !!latest, _version: cur.version, _createdAt: cur.createdAt, _updatedAt: cur.updatedAt,
                // The draft's own version is what a compare-and-swap write needs to name.
                ...(draft ? { draft: draft.value, _draftVersion: draft.version } : {}),
                ...provFor(cur.aiProvenanceId),
                // TARGET-082: an AI shown a warning-classified record is told so, per item.
                ...warningFieldSnake(cur),
            };
            if (bounded) {
                const size = JSON.stringify(item).length;
                if (notOpened.length || (found.length > 0 && chars + size + 1 > itemBudget)) { notOpened.push(asked); continue; }
                chars += size + 1;
            }
            shown.push(cur);
            draftOf.push(latest ? draft : undefined);
            found.push(item);
            askedOf.push(asked);
        }
        // The content risk marks travel with each item to an AI reader; a held item's value and draft
        // are not in this answer (services/content/risk-read.ts). The record's provenance names its
        // writer, which tells the read whether the words came from the reader's own person. A draft
        // beside a published copy is another person's words with marks and a hold of its own.
        const riskOf = async () => {
            const drafts = draftOf.flatMap((d, i) => (d ? [{ d, i }] : []));
            const read = await riskForRead(deps, riskReaderOf(caller), [...shown, ...drafts.map(x => x.d)].map(recordRiskItem));
            const ofDraft = new Map(drafts.map((x, n) => [x.i, read.items[shown.length + n] ?? null]));
            return { warning: read.warning, items: found.map((it, i) => {
                const item = withRisk(it, read.items[i] ?? null, ['value', 'draft']);
                const dr = ofDraft.get(i);
                // Only when it says something of the draft: a mark (also an accepted one), a hold, or a
                // check that is not complete. An ordinary draft adds no field to the item.
                return dr && (dr.marks.length || dr.held || dr.unchecked) ? { ...item, draft_content_risk: dr, ...(dr.held ? { draft: null } : {}) } : item;
            }) };
        };
        let rr = await riskOf();
        let items = rr.items;
        if (bounded) {
            // The marks are part of each item (a mark with its excerpt is over a thousand characters),
            // so the cut that counts is made on the items as they are answered. When it drops some,
            // the marks are read again for the ones kept: the warning counts the items of THIS answer.
            let keep = 0;
            let total = 0;
            for (const it of items) {
                const size = JSON.stringify(it).length + 1;
                if (keep > 0 && total + size > itemBudget) break;
                total += size;
                keep++;
            }
            if (keep < items.length) {
                notOpened.unshift(...askedOf.slice(keep));
                shown.length = keep;
                found.length = keep;
                draftOf.length = keep;
                rr = await riskOf();
                items = rr.items;
            }
        }
        // A reader other than the maker opened an AI-made record: a use (services/value/signal-buffer.ts).
        for (const cur of shown) recordValueRead({ ownerGaii: cur.ownerGaii, key: cur.key, readerPrincipal: caller.principal });
        return { ok: true, data: { ...(rr.warning ? { content_risk_warning: rr.warning } : {}), organism_id: organismId, ws, mode: 'content',
            // Before the items, so a reader sees it without reading to the end of a long answer.
            ...(notOpened.length ? { not_opened: notOpened, not_opened_note: `These ids were not opened: the ${found.length} before them reached the size of one answer. Ask for them in the next call.` } : {}),
            items, ...(missing.length ? { missing } : {}),
            ...(ambiguous.length ? { ambiguous, ambiguous_note: 'These ids are records of more than one space; each was answered from the first space. Pass `space` to read another.' } : {}),
            ...(got.truncated ? { truncated: true } : {}),
            ...(args.reader.warnings.length ? { classification_warnings: args.reader.warnings } : {}) } };
    }

    const apps = (((await metaReader.pick(ws, 'meta.apps', items))?.value as { apps?: unknown[] } | undefined)?.apps) ?? [];
    // How this workspace takes a member's change, and each document space's section index: the
    // copies that count, so an agent sees the tree it would be changing and knows whether its change
    // lands at once or waits for an approval.
    const rulesValue = (await metaReader.pick(ws, 'meta.rules', items))?.value as { member_changes?: unknown; workflow_agent_model?: unknown } | undefined;
    const rules = {
        member_changes: normalizeMemberChangeRule(rulesValue?.member_changes) ?? DEFAULT_MEMBER_CHANGE_RULE,
        workflow_agent_model: normalizeWorkflowAgentModelRule(rulesValue?.workflow_agent_model) ?? DEFAULT_WORKFLOW_AGENT_MODEL_RULE,
    };
    const sections: Record<string, unknown[]> = {};
    for (const ot of manifest.objectTypes ?? []) {
        if (!(ot.mode === 'document' || (!ot.mode && ot.kind === 'document'))) continue;
        const rec = await metaReader.pick(ws, `meta.sections.${ot.name}`, items);
        if (rec) sections[ot.name] = readStoredSections(rec.value);
    }
    const counts: Record<string, number> = {};
    const opened = ((await metaReader.pick(ws, 'meta.opened', items))?.value ?? {}) as Record<string, string>;
    // A title is words of the item. An entry held from an AI reader has its id and its hold instead, one
    // question for the whole index, and the title filter below then finds it by its id only.
    const currentOf = (slot: Slot): MemoryRecord => slot.latest ?? slot.draft!;
    const all = [...spaces.values()].flatMap(s => [...s.inst.values()].map(currentOf));
    const held = [...await heldRecords(deps, riskReaderOf(caller), all)];
    const holds = held.length ? (await riskForRead(deps, riskReaderOf(caller), held.map(recordRiskItem))).items : [];
    const holdOf = new Map(held.map((r, i) => [r, holds[i]]));
    const titleOf = (cur: MemoryRecord, id: string) => {
        if (!holdOf.has(cur)) return { title: entryTitle(cur.value, id) };
        const risk = holdOf.get(cur);
        return { title: null, held: true as const, ...(risk ? { content_risk: { kinds: risk.kinds, held: risk.held, ...(risk.ref ? { ref: risk.ref } : {}) } } : {}) };
    };
    const listed = [...spaces].map(([name, s]) => {
        const isDocSpace = s.ot.mode === 'document' || (!s.ot.mode && s.ot.kind === 'document');
        const entries = [...s.inst.entries()]
            .map(([id, slot]) => {
                const cur = currentOf(slot);
                return { id, ...titleOf(cur, id), updated: cur.updatedAt, version: slot.latest?.version ?? 0, bytes: byteLen(cur.value), published: !!slot.latest, has_draft: !!slot.draft, ...warningFieldSnake(cur), ...(isDocSpace ? pageLifeOf(cur, opened[`${name}/${id}`]) : {}) };
            })
            .sort((a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id < b.id ? -1 : 1));
        counts[name] = entries.length;
        return { name, namespace: s.ot.namespace, entries };
    });
    // Row spaces answer with a count, never with rows: this index materialises every value.
    const rowSpaces = await workspaceRowIndex({ storage, config }, organismId, ws, manifest.objectTypes as RowObjectType[] | undefined);
    for (const [name, s] of Object.entries(rowSpaces)) counts[name] = s.rows;
    const schemas = await readWorkspaceSchemas(storage, organismId, ws);

    // Everything the index answers with beside the entries themselves.
    const head = { organism_id: organismId, ws, mode: 'index', manifest,
        // The stored manifest record's version, which aimeat_workspace_update takes back as
        // expected_version (not the manifest's own manifestVersion field, its format version).
        manifest_version: manRec.version,
        apps, rules, counts };
    const tail = {
        // What the organism's creators ask a member's AI to do here (services/place/directives.ts).
        // On the index only: a batch open reads nothing but the records it opens (C7), and the AI
        // reads the index before it opens records.
        ...await directiveFields(deps, caller.ownerName, organismId, ws),
        // The AI rules of this workspace and its organism, and which acts wait for a person here
        // (services/place/agent-policy.ts). On the index only, as the directive is.
        ...await agentPolicyFields(deps, organismId, ws),
        // More rows than one read loads: the index is not the whole workspace (services/workspace-read/content.ts).
        ...(got.truncated ? { truncated: true } : {}),
        // Every warning-classified record this read showed, the manifest and meta records included.
        ...(args.reader.warnings.length ? { classification_warnings: args.reader.warnings } : {}),
        ...(Object.keys(sections).length ? { sections } : {}),
        ...(Object.keys(schemas).length ? { schemas } : {}),
        ...(Object.keys(rowSpaces).length ? { row_spaces: rowSpaces } : {}),
    };
    const hint = 'Titles only. Open the ones you need with aimeat_workspace_read(ids:["<id>", ...]) to get their full values.'
        + (held.length ? ' An entry with `held` is kept back from an AI for its content risk marks, its title too: its owner or the workspace admin releases it with aimeat_content_risk { action: "release" }.' : '')
        + (Object.keys(schemas).length ? ' `schemas` is what is locked on each records space now — edit that map and send it back through aimeat_workspace_update, which REPLACES it.' : '')
        + (Object.keys(rowSpaces).length ? ' Row spaces show a count and a span here; read their rows with aimeat_workspace_rows_read.' : '');

    if (!bounded) {
        const index: Record<string, unknown[]> = {};
        for (const s of listed) index[s.name] = s.entries;
        return { ok: true, data: { ...head, index, ...tail, hint } };
    }
    // One page per space, and the whole answer inside the tool answer budget: what the rest of the
    // answer takes is counted first, and the entries get what is left (./read-page.ts).
    const only = space ? listed.find(s => s.name === space || s.namespace === space) : undefined;
    if (space && !only) return refuse(400, 'INVALID_INPUT', `This workspace has no records or document space "${space}". Its spaces: ${listed.map(s => s.name).join(', ') || 'none'}.`);
    const fixedChars = JSON.stringify({ ...head, ...tail, hint }).length;
    const { index, page } = pageIndex(listed, {
        limit: pageLimitOf(bounded.limit), q: bounded.q,
        ...(only ? { only: only.name } : {}), ...(cursorAt ? { cursor: cursorAt } : {}),
        budgetChars: Math.max(toolAnswerBudgetChars(config) - fixedChars - 2000, 4000),
    });
    const moreSpaces = Object.keys(page.more);
    return { ok: true, data: { ...head, index, page, ...tail,
        hint: hint + (moreSpaces.length
            ? ` The index shows the newest ${page.limit} entries of a space at most; \`counts\` has every space's total and \`page.more\` what is left. Next page of a space: aimeat_workspace_read with space:"<space>" and cursor:"<its next_cursor>". One record by its title or id: q:"<text>".`
            : '') } };
}

export interface WriteWorkspaceDraftsArgs {
    organismId: string; ws: string;
    space?: string; value?: unknown; id?: string; section?: string;
    /** BATCH: an array of { value, space?, id?, section? }. All-or-nothing. */
    items?: unknown;
    aiProvenance?: DeclaredProvenance;
    aiProvenanceId?: string;
    /**
     * The NODE's own stamp, for a write whose bytes a script produced rather than the caller: the
     * extension sandbox. A declaration (`aiProvenance`) is the caller asserting how content was
     * made and needs `provenance:write`; this is the node recording what it ran, stamped by the
     * node with the pipeline naming the producer, and needs no scope. Mutually exclusive with
     * `aiProvenance`, and it wins when both are given.
     */
    nodeStamp?: { level?: AiProvenanceLevel; method?: AiProvenanceMethod };
    /** Which door orchestrated the write, for the provenance record. */
    pipeline: string;
    /**
     * COMPARE-AND-SWAP on the draft, single-record writes only: land only if the stored draft is
     * still at this version; `null` means "only if there is no draft yet". Refused with
     * VERSION_CONFLICT and nothing written.
     */
    ifVersion?: number | null;
}

/**
 * Write one draft or a batch of them. Every item is resolved and schema-validated before ANY is
 * written; a document with no id gets a generated one, so a half-landed batch retried would
 * duplicate what landed. Content is authored under the member GHII with the caller as the hand.
 */
export async function writeWorkspaceDraftsOp(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, args: WriteWorkspaceDraftsArgs,
): Promise<WorkspaceOpResult<Record<string, unknown>>> {
    const { storage, config } = deps;
    const { organismId, ws } = args;
    const deny = await denyReason(storage, caller, organismId); if (deny) return deny;
    // The rule is services/place/namespace-access.ts, the one the HTTP door answers to.
    const writeRefusal = await checkOrganismNamespaceAccess({ storage, config },
        { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes }, `${wsRoot(organismId, ws)}.probe`, 'write');
    // The rule's own status, code and reason reach the caller. Only a missing contributor role is told
    // to request access: the rule's sentence for it names the internal probe key. Every other refusal
    // (an agent the organism does not admit, an owner who is not a member, an attached agent of a
    // non-member) has its own way out, and "request access" sent the creator's agent to ask for its own
    // workspace (2026-11-10).
    if (writeRefusal) {
        return refuse(writeRefusal.status, writeRefusal.code, writeRefusal.code === 'CONSENT_REQUIRED'
            ? 'You do not hold the contributor role in this workspace, so you cannot write to it. Request it with aimeat_workspace_access(action:"request") and wait for the workspace\'s creator to approve.'
            : writeRefusal.message, writeRefusal.details);
    }
    const norm = normalizeWriteItems({ space: args.space, value: args.value, id: args.id, section: args.section, items: args.items });
    if ('error' in norm) return refuse(400, 'INVALID_INPUT', norm.error);
    const batch = args.items !== undefined && args.items !== null;
    if (batch && args.ifVersion !== undefined) return refuse(400, 'INVALID_INPUT', 'ifVersion applies to a single record, not to a batch');
    const root = wsRoot(organismId, ws);
    const types = await readManifestTypes(storage, organismId, ws);
    // Every item's space is settled before any item is touched: normalising a document's images
    // changes the visibility of the files it embeds, which is a write.
    const resolved: ResolvedWriteItem[] = [];
    for (const [i, want] of norm.items.entries()) {
        const item = resolveWriteItem(want, types, batch ? `items[${i}]` : undefined, { organismId, ws });
        // A space the manifest does not declare is the shared UNDECLARED_SPACE refusal (422), the
        // same one POST /v1/memory answers; a missing id is this door's own 400.
        if ('error' in item) return item.refusal ?? refuse(400, 'INVALID_INPUT', item.error);
        resolved.push(item);
    }
    // A record space that names extensions takes the draft of a caller that is not a person only
    // through one of them (services/place/fenced-space.ts). Asked here with each item's real key, because
    // the access check above reads a stand-in key that lies in no space; one fenced item refuses the
    // whole batch, before any item is validated or written.
    const fenced = await fencedOpRefusal(deps, caller, organismId, ws,
        { keys: resolved.map(item => `${root}.${item.namespace}.${item.instanceId}.draft`) });
    if (fenced) return fenced;
    // The organism rule for each item's real key, as POST /v1/memory asks it. The check above reads a
    // stand-in key that lies in no space, so the workspace's meta rule (keys under `.meta`) never
    // fired here and a contributor's draft landed in a declared meta space this route's twin refuses
    // (feature-list audit 61).
    for (const [i, item] of resolved.entries()) {
        const key = `${root}.${item.namespace}.${item.instanceId}.draft`;
        const itemRefusal = await checkOrganismNamespaceAccess({ storage, config },
            { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes, extension: caller.extension }, key, 'write', undefined, { act: 'auto' });
        if (itemRefusal) return refuse(itemRefusal.status, itemRefusal.code, `${batch ? `items[${i}]: ` : ''}${itemRefusal.message}`, itemRefusal.details);
    }
    // An item held from this caller, written back as the read gave it: without its words (content-risk/risk-echo.ts).
    const emptied = await heldEchoRefusal({ storage, config }, caller, resolved.map(item => ({ key: `${root}.${item.namespace}.${item.instanceId}.draft`, value: item.value })));
    if (emptied) return refuse(emptied.status, emptied.code, `${batch ? `items[${emptied.at}]: ` : ''}${emptied.message}`, emptied.details);
    const planned: { key: string; v: unknown; item: ResolvedWriteItem }[] = [];
    for (const [i, item] of resolved.entries()) {
        const key = `${root}.${item.namespace}.${item.instanceId}.draft`;
        let v = withoutRiskMark(coerceValue(item.value, item.instanceId));
        // An HTML page is checked and given its text before the schema reads it, so a space whose
        // schema requires `markdown` takes a page, and every Markdown reader reads it as its text.
        if (item.isDoc) {
            const page = normalizeHtmlPageValue(v);
            if (!page.ok) return refuse(400, 'INVALID_INPUT', `${batch ? `items[${i}]: ` : ''}${page.message}`);
            v = page.value;
        }
        // NO `workspaceRef` HERE, AND THAT IS THE POINT. Passing it opens every embedded file to
        // the workspace's members as a side effect of rewriting the URL — a write, inside the loop
        // that decides whether to write at all. The rewritten URL is identical either way; the
        // visibility is applied below, once nothing can still refuse.
        if (item.isDoc) v = await normalizeDocValueImages(storage, config, v, caller.ownerName);
        const valid = await validateMemoryWrite(key, schemaViewOfDocument(v, item.isDoc), storage);
        if (!valid.valid) return refuse(422, 'SCHEMA_VALIDATION_FAILED', `${batch ? `items[${i}]: ` : ''}Draft rejected by schema: ` + JSON.stringify(valid.errors), { violations: valid.errors });
        planned.push({ key, v, item });
    }
    const wsArchived = await archivedRefusal(storage, `${root}.`);
    if (wsArchived) return refuse(409, 'ARCHIVED', wsArchived);
    const sealed = await archivedRecords(storage, planned.map(p => recordBaseOf(p.key)), caller.ownerGhii);
    const sealedAt = planned.findIndex(p => sealed.has(recordBaseOf(p.key)));
    if (sealedAt !== -1) return refuse(409, 'ARCHIVED', `${batch ? `items[${sealedAt}]: ` : ''}${RECORD_ARCHIVED}`);
    const overLimit = await checkWorkspaceWriteLimits(storage, config, caller.ownerGhii, planned, i => (batch ? `items[${i}]: ` : ''));
    if (overLimit) return refuse(413, 'LIMIT_EXCEEDED', overLimit);
    // A declaration the caller may not make, asked of the grant and the session, is refused before
    // any write; it was thrown inside the loop and answered 500 on HTTP (F2).
    if (!args.nodeStamp) {
        const declarationRefusal = await provenanceDeclarationRefusal(storage, {
            principal: caller.principal, declaredId: args.aiProvenanceId, declared: args.aiProvenance,
            enabled: config.aiProvenance, scopes: caller.scopes,
        });
        if (declarationRefusal) return refuse(403, 'SCOPE_DENIED', declarationRefusal.message);
    }

    // The embedded files are opened to the workspace's members in the loop below, each document's
    // right after ITS write has landed, and never before. Above this line a batch's second item
    // could still send the whole call back 422, 409 or 413; and the compare-and-swap inside the loop
    // is a refusal too, so a write that lost it answered 409 with the images already readable and
    // nothing written (2c0639ff342e).
    const written: Record<string, unknown>[] = [];
    let lastProvenanceId: string | undefined;
    for (const { key, v, item } of planned) {
        // Per ITEM: a batch of twenty records is twenty different sets of bytes. A draft lands
        // private; publishing is what makes it readable, and the publish path re-derives the label.
        const provenanceSurface = {
            surface: { visibility: 'private' as const, humanAudience: true },
            labelPolicy: config.aiLabelPublic,
            nodeId: config.nodeId,
            baseUrl: config.baseUrl,
            enabled: config.aiProvenance,
        };
        // THE RECORD IS STORED ONLY IF THE DRAFT LANDS. The draft names the record's id, so the record
        // is built and checked here, and held: writeWorkspaceRecord stores it once the draft has
        // landed (onLanded). A write that loses the compare-and-swap below stores none, where it
        // used to leave a record about bytes that were never stored; the store is append-only, so
        // one written first could not have been taken back. A declaration the caller may not make
        // still throws here, before anything is written.
        const held: AiProvenanceRecordRow[] = [];
        const provenanceId = args.nodeStamp
            ? await stampAutonomousOutput(storage, {
                principal: caller.principal, content: item.isDoc ? documentContentBytes(v) : memoryContentBytes(v),
                level: args.nodeStamp.level, method: args.nodeStamp.method, pipeline: args.pipeline,
                ...provenanceSurface, held, mediaKind: mediaKindOfValue(v),
            })
            : await provenanceForWrite(storage, {
                principal: caller.principal, scopes: caller.scopes, content: item.isDoc ? documentContentBytes(v) : memoryContentBytes(v),
                declaredId: args.aiProvenanceId, declared: args.aiProvenance, pipeline: args.pipeline,
                ...provenanceSurface, held, mediaKind: mediaKindOfValue(v),
            });
        lastProvenanceId = provenanceId ?? lastProvenanceId;
        const prev = await findWorkspaceRecord(storage, key);
        // The batch was measured above; each write takes its room once more, so writes at the same moment
        // do not each take the last of it (services/quota/room.ts).
        const adds = valueBytesOf(v) - (prev?.ownerGaii === caller.ownerGhii ? valueBytesOf(prev.value) : 0);
        const room = await reserveRoom({ storage, config }, memoryRoom({ storage, config }, caller.ownerGhii, adds, caller, undefined, [key]));
        if (!room.ok) return refuse(413, 'LIMIT_EXCEEDED', `${batch ? `items[${written.length}]: ` : ''}${room.reason}${written.length ? ` The ${written.length} before it were written.` : ''}`);
        const outcome = await writeWorkspaceRecord({ storage, config }, {
            key, value: v, owner: caller.ownerGhii, prev, aiProvenanceId: provenanceId, principal: caller.principal,
            ...(args.ifVersion !== undefined ? { ifVersion: args.ifVersion } : {}),
            onLanded: () => storeHeldProvenance(storage, held),
        }).finally(room.release);
        if (!outcome.written) {
            return refuse(409, 'VERSION_CONFLICT',
                `Draft at ${key} is at version ${outcome.version}, not ${args.ifVersion ?? 'absent'}; nothing was written. Read it again and retry.`,
                { version: outcome.version });
        }
        // The draft landed, so its embedded files may now be opened to the workspace's members.
        if (item.isDoc) await scopeDocImagesToWorkspace(storage, config, v, caller, `${organismId}/${ws}`);
        // And every file the value links that the writer controls (services/record/record-files.ts).
        await scopeRecordFilesToWorkspace(storage, v, caller, `${organismId}/${ws}`);
        // Filing under a section changes the space's section index, which is the workspace's own
        // record: the member change door writes it into the copy that counts, or files it as a
        // suggestion when the workspace's rule asks members to suggest. It wrote a copy under the
        // caller before, which a plain member's write was then refused (2026-09-24) and never read.
        let filing: Record<string, unknown> | undefined;
        if (item.isDoc && item.section) {
            const r = await fileDocumentInSection({ storage, config },
                { principal: caller.writerGaii, owner: caller.ownerName, roles: caller.roles },
                { orgId: organismId, ws, space: item.space, docId: item.instanceId, section: item.section });
            filing = isRefusal(r)
                ? { status: 'refused', code: r.code, message: r.message }
                : { status: r.status, ...(r.suggestion ? { suggestion_id: r.suggestion.id } : {}) };
        }
        written.push({ written: key, id: item.instanceId, space: item.space, mode: item.isDoc ? 'document' : 'records', section: item.section ?? null, ...(filing ? { section_filing: filing } : {}), version: outcome.version });
    }
    emitChange('organisms');
    emitWorkspaceChange(organismId, ws);
    const echo = await writeProvenanceEcho(storage, config, lastProvenanceId);
    return { ok: true, data: batch ? { count: written.length, items: written, ...echo } : { ...written[0], ...echo } };
}

export interface PublishWorkspaceArgs {
    organismId: string; ws: string; namespace: string; id: string; expectedVersion?: number | null;
    /** The requester's note to the approver when the publish waits for one, already checked (cleanApprovalNote). */
    note?: string;
    /** Set by the workflow service on its own publish of a workflow record (workflow-space.ts). No route or tool sets it. */
    viaWorkflows?: true;
    /** The draft the caller read and checked: another one is not published, and the answer is 409 DRAFT_CHANGED. */
    expectDraft?: DraftBinding;
    /**
     * What the organism's publish review gate does to this call. Absent: refused 409 GATE_ENABLED,
     * as the help backlog, the workflow services and the extension sandbox expect. 'ask' (the node MCP
     * tool only): the approval POST /v1/organisms/:id/publish files is filed, and the call is refused
     * with 409 PUBLISH_APPROVAL_REQUIRED naming it.
     */
    onGate?: 'ask';
}

/**
 * Publish a draft: the same publishDraft POST /v1/organisms/:id/publish calls, behind the same
 * gates (membership, the meta.* role, archive, the publish gate), with the decision-log entry and
 * the timeline snapshot the web door writes.
 */
export async function publishWorkspaceOp(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, args: PublishWorkspaceArgs,
): Promise<WorkspaceOpResult<{ published: string; version: number; skipped?: boolean }>> {
    const { storage, config } = deps;
    const { organismId, ws, id } = args;
    // A space's name is taken as well as its namespace, before the role check and the fence read it.
    const namespace = await resolveSpaceNamespace(storage, organismId, ws, args.namespace);
    const H = createOrganismGate(config, storage);
    const deny = await denyReason(storage, caller, organismId); if (deny) return deny;
    // A workflow's record is published by the workflow service, which also installs it.
    const held = args.viaWorkflows ? null : workflowSpaceRefusal(namespace, 'publish', id);
    if (held) return held;
    const role = await memberRoleOf(storage, caller, organismId);
    if (!role || !canWriteNamespaceRule(role, namespace)) {
        return refuse(403, 'ACCESS_DENIED', 'Admin/creator role required to publish in a meta.* namespace');
    }
    // A record space that names extensions takes the publish of a caller that is not a person only
    // through one of them (services/place/fenced-space.ts): publishing a draft is what makes it the
    // record, and this operation asks no access rule with the record's key.
    const fenced = await fencedOpRefusal(deps, caller, organismId, ws, { key: `${wsRoot(organismId, ws)}.${namespace}.${id}.latest` });
    if (fenced) return fenced;
    // The write test a draft write asks, with the draft's key: the workspace's creator, an organism
    // admin, or a holder of the creator's contributor grant. Publishing consumes the draft. It names
    // the act, which files the agent policy's approval, only when there is a draft to publish; with
    // none, its refusal still comes first and then NOT_FOUND, and nobody is asked to approve nothing.
    const base = `${wsRoot(organismId, ws)}.${namespace}.${id}`;
    const hasDraft = (await H.draftedInstances(organismId, ws, namespace, [id])).has(id);
    const access = await checkOrganismNamespaceAccess({ storage, config },
        { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes, extension: caller.extension },
        `${base}.draft`, 'write', undefined, hasDraft ? { act: 'publish', ...(args.note ? { note: args.note } : {}) } : undefined);
    if (access) return refuse(access.status, access.code, access.message, access.details);
    if (!hasDraft) return refuse(404, 'NOT_FOUND', `No draft at ${base}.draft`);
    const archived = await archivedRefusal(storage, `${wsRoot(organismId, ws)}.`);
    if (archived) return refuse(409, 'ARCHIVED', archived);
    // Asked before the review gate too: nobody is asked to approve a publish that is then refused.
    if (await isRecordArchived(storage, base)) return refuse(409, 'ARCHIVED', RECORD_ARCHIVED);
    const gate = publishGateOf(await readOrganismConfig(storage, organismId));
    if (gate && args.onGate === 'ask') {
        // The approval POST /v1/organisms/:id/publish files (services/workspace/operations/publish-approval.ts),
        // answered as a refusal because nothing was published. A repeated call answers the pending
        // approval of the same record and draft instead of filing a second one.
        const filed = await filePublishApproval(storage, { organismId, ws, namespace, instance: id, actor: caller.writerGaii, expectedVersion: args.expectedVersion ?? null, ...(args.note ? { note: args.note } : {}), reusePending: true }, gate);
        if (!filed.ok) return filed.refusal;
        const a = filed.approval;
        const approvalsUrl = `/v1/organisms/${organismId}/approvals?status=pending`;
        const decideUrl = `/v1/profile?tab=organisms&org=${encodeURIComponent(organismId)}&ws=${encodeURIComponent(ws)}`;
        const approver = a.approverRole === 'member' ? 'a member of the organism' : a.approverRole === 'admin' ? 'an owner or admin of the organism' : 'an owner of the organism';
        return refuse(409, 'PUBLISH_APPROVAL_REQUIRED',
            `Not published. This organism asks a person to approve each publish, so ${filed.reused ? 'the approval already asked for' : 'an approval was filed for'} ${namespace}.${id}: approval ${a.id} waits for ${approver} (GET ${approvalsUrl}; a person decides it at ${decideUrl}). The draft is published when the approval is approved. Calling this again does not publish; it answers the same approval. Tell your person.`,
            { approval_id: a.id, organism_id: organismId, ws, namespace, id, status: a.status, approver_role: a.approverRole, approvals_url: approvalsUrl, decide_url: decideUrl, reused: filed.reused });
    }
    if (gate) return refuse(409, 'GATE_ENABLED', 'Publishing requires human approval (the publish gate is on). Leave it as a draft for the owner to review and publish.');
    const result = await H.publishDraft(organismId, ws, namespace, id, caller.writerGaii, args.expectedVersion ?? null, args.expectDraft);
    if (!result.ok) {
        if (result.code === 'ARCHIVED') return refuse(409, 'ARCHIVED', RECORD_ARCHIVED);
        if (result.code === 'DRAFT_CHANGED') return refuse(409, 'DRAFT_CHANGED', 'The draft changed while it was being published, so nothing was published. Read it again and publish that one.');
        // A space the manifest does not declare: publishDraft's own refusal, the shared 422
        // UNDECLARED_SPACE every publish door answers, made before anything was published.
        if (result.code === 'UNDECLARED_SPACE') return result.refusal;
        return result.code === 'NO_DRAFT'
            ? refuse(404, 'NOT_FOUND', `No draft at ${base}.draft`)
            : refuse(409, 'PUBLISH_REFUSED', 'Publish refused: ' + JSON.stringify(result.violations), { violations: result.violations });
    }
    emitChange('organisms');
    // A no-op re-publish leaves no new version, so it earns no audit entry and no snapshot either.
    if (result.skipped) return { ok: true, data: { published: base, version: result.version, skipped: true } };
    await H.writeDecision(organismId, caller.writerGaii, `published ${namespace}.${id} v${result.version}`, [`${namespace}.${id}`]);
    void updateOrganismStructure(storage, config, organismId, { event: 'content published', actor: caller.writerGaii }).catch(err => { logger.warn('publish: timeline best-effort', { error: String(err) }); });
    void import('../onboarding/funnel.js')
        .then(m => m.recordActivation(storage, config, caller.ownerName, 'workspace'))
        .catch(err => { logger.warn('publish: activation marker is best-effort', { error: String(err) }); });
    return { ok: true, data: { published: base, version: result.version } };
}

// The batch publish moved to ./records-publish-op.ts (max-file-lines) and is re-exported for its importers.
export { publishRecordsBatchOp, BATCH_PUBLISH_MAX, type PublishRecordsBatchArgs, type PublishRecordsBatchData } from './operations/records-publish-op.js';

// The batch delete moved to ./workspace-records-delete-op.ts (max-file-lines) and is re-exported for its importers.
export { deleteRecordsBatchOp, BATCH_DELETE_MAX, type DeleteRecordsBatchArgs, type DeleteRecordsBatchData } from './records-delete-op.js';
