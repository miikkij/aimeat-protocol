/**
 * @file src/services/workspace/operations/gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organism and workspace gate the routes, the MCP tools and the services share.
 *   `createOrganismGate(config, storage)` returns the closure-bound helpers (membership and role
 *   checks, workspace registry lookups, draft publish and revert, share meta, the decision log) that
 *   take no Express request or response; routes/organisms/shared.ts adds the Express forms (the gates
 *   that send their own refusal, the invite-code middleware chain, the archive handler) for the
 *   organism route groups.
 * @structure createOrganismGate(config, storage) · OrganismGate · BatchPublishItemResult
 * @usage const H = createOrganismGate(config, storage); await H.writeDecision(organismId, by, summary, refs);
 * @version-history
 *   2027-01-02 — A published record names the app that wrote its draft, or the app that publishes it (writtenByApp).
 *   2026-12-30 — workspaceCountsByOrg and workspaceNamesByOrg read each registry through registryEntriesOf: one
 *     organism's record of another form ended the list of all of them (security review portion 98, V3-4).
 *   2026-12-29 — publishDraftsBatch reads a direct value and a named version only where the caller gave one for that
 *     id: an id such as `constructor` found the property every object has.
 *   2026-12-29 — A publish tells the memory-write event who published, and names nobody when a visitor or a
 *     program caused it (`fromOutside`, `unnamed`).
 *   2026-12-26 — A row of the decision log is `meta.decisions.gate-<uuid>`, which no memory route writes, so the
 *     approvals export tells it from a decision somebody wrote there (security review portion 72, F-b74534863d).
 *   2026-12-26 — publishDraft refuses a publish that names another version than the published one in every
 *     space, as publishDraftsBatch does; only a space that demands the version refused it (security review,
 *     decision U4-12). pruneDecisionLog moved unchanged to decision-archive.ts (the 800-line limit).
 *   2026-12-26 — Two publishes of one record at the same moment: publishDraft and publishDraftsBatch store what
 *     they decided only while the record they read is still the stored one, and decide again when it is not. A
 *     draft goes at the version that was read. A single publish opens a document's files after it is stored,
 *     as the batch does (publish-store.ts; security review portion 65, coherence C1).
 *   2026-12-25 — publishDraft and publishDraftsBatch answer ARCHIVED for an archived record; the scan leaves
 *     archived rows out, so it was published over as version 1 (security review portion 59, coherence C1).
 *   2026-12-24 — A person's publish of what an AI drafted is logged where a permission to use AI is
 *     written down (ai-permission/results.ts).
 *   2026-12-24 — publishDraft stores the version copy and .latest in one transaction, and prunes the older
 *     versions after it (security review portion 41).
 *   2026-12-23 — The version copy is stored after the published record's content risk entry, and a publish
 *     whose write fails puts the earlier entry back (content/risk-publish.ts; security review portion 41).
 *   2026-12-23 — A publish gives the published record what was decided on the draft's content risk marks: a
 *     publish by an approver ended a hold, and a released draft was held again (content/risk-publish.ts;
 *     security review portion 41).
 *   2026-12-23 — publishDraftsBatch `fromOutside`: the publish marks what a webhook or a public form sent, on
 *     the record of whoever holds it; the callers marked it under the webhook's or the form's owner. A
 *     published document opened again as a draft gives the draft its content risk entry (security review
 *     portion 41).
 *   2026-12-23 — The draft's content risk entry stays with the draft while it is in the bin
 *     (content-record/risk-holder.ts), and the published copy's goes with it when a publish gives the copy another
 *     holder (security review portion 41).
 *   2026-12-16 — A publish that consumes a draft removes the draft's content risk entry from the
 *     workspace's record (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   2026-12-14 —shareGateDenied decides "a member of the organism" (the 'organism' access, and a
 *     member's pass through a password share) by services/audience.ts isOrganismMember: an agent on
 *     the agent list whose owner is not an active member no longer reads what is shared with the
 *     members (security review portion 5, C6, decided 2026-12-14).
 *   2026-12-13 — canReadWsManifest passes the node id to grantOwnerOf, which reads the grants where
 *     they are filed (coherence review 2026-12-13, C1).
 *   2026-12-13 — ensureConsent is services/consent/write.ts ensureConsentGranted: a workspace
 *     contribution share leaves its grant row in the trail and its event in the person's feed, as a
 *     consent given on the consent routes does (coherence review C1).
 *   2026-12-12 — A publish approval is bound to the draft it was filed for (draftBinding: holder,
 *     version, digest), and publishDraft answers DRAFT_CHANGED for another; publishDraftsBatch checks
 *     each record against the lock of its own key and names the draft's author to the content risk
 *     read, as publishDraft does (unit review 2026-12-10, F-9d2fa4f7f9, F-2af498464b, F-4c5000ef59).
 *   2026-12-11 — publishDraftsBatch takes `bindLinkedFiles: false`: a public form's submission no
 *     longer opens the files a visitor's text links (unit review 2026-12-10, X-7e6a6818e3, F-6c30a43fe7).
 *   2026-12-06 — canReadWsManifest reads a grant where it is filed (access-guard.ts grantOwnerOf): under
 *     the organism when it holds the workspace, also when the creator's own manifest copy counts.
 *   2026-12-06 — reopenRefusal counts the bare key as a published state and reads what
 *     revertRecordToDraft reads (record-helpers.ts reopenRefusalOf), so a record stored only under its
 *     bare key can be reopened (wish-a-reopen-falls-back-to-the-bare-key-when-a-record-has-no-lat).
 *   2026-12-06 — draftedInstances and reopenRefusal: whether a publish or a reopen can happen, from one
 *     value-free key read, so those paths file no approval for an act that can only be refused
 *     (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   2026-12-05 — canReadWsManifest asks readsAsWorkspaceCreator, and findWsEntry answers the
 *     registry copy's holder, so a workspace the organism holds itself is read by the account that
 *     made it and its grants are found under the organism (services/place/own-namespace.ts).
 *   2026-12-05 — The decision log's trim copies each row to its month's archive before deleting it
 *     (services/workspace/operations/decision-archive.ts), and drops archive months past organismDecisionArchiveMonths.
 *   2026-12-01 — publishDraft and publishDraftsBatch raise the memory bands (80% and 95%) for the principals
 *     they wrote keys for (checkMemoryQuotaAlarmFromTotals); a publish asked none of them before.
 *   2026-11-21 — The batch publish applies the lock's mode through effectiveSchemaOf, its hand copy
 *     gone, and a strict lock over a schema that says additionalProperties: true names that in the
 *     refusal (explainStrictClose), as the single write does.
 *   2026-11-20 — The published value's size goes to recordMemoryTouch, so the value signals tell a publish
 *     of a draft as it was from a correction (services/value/signal-buffer.ts).
 *   2026-11-08 — publishDraft and publishDraftsBatch keep the holder's `status` when a publisher of
 *     another account publishes over a living-document config (services/living/config-publish.ts): a
 *     member's republish resumed a paused document or revived a retired one (secaudit2026nov08b round 15,
 *     living-pulse-spend.ts:livingConfigContent:status-outside-allowance-hash).
 *   2026-11-04 — The fallbacks for a storage without listMemoryKeysByPrefix, bulkDeleteMemory,
 *     bulkSetMemory or getMemoryByKeysAnyOwner are gone: all four are required on Storage (codebase
 *     analysis 2026-11-03, item D-e).
 *   2026-11-04 — Moved unchanged from routes/organisms/shared.ts, which was extracted from
 *     routes/organisms.ts (max-file-lines); the history below is that file's. The factory is
 *     createOrganismGate and keeps the helpers that take no Express type; memberRole and
 *     shareGateDenied take what they read (`auth`, and `headers` for the share token), which an
 *     Express request satisfies. requireWsManager, requireOrgAdmin, codeInviteGuards,
 *     requireOrgMember and archiveHandler stay in routes/organisms/shared.ts (codebase analysis
 *     2026-11-03, item D-f).
 *   2026-11-02 — publishDraft and publishDraftsBatch record the publisher in the memory write tally for
 *     the `.latest` they write, as every memory write door does: a member of another account who
 *     publishes over an owner's living-document config is its latest writer, so the unattended pulse
 *     asks the owner before it reads or spends for it (secaudit2026nov02d round 13).
 *   2026-10-30 — A published document's embedded images are bound by the publisher's principal too.
 *   2026-10-30 — publishDraft and publishDraftsBatch bind every file a published value links with
 *     /v1/pub, and the publisher controls, to the workspace (services/record/record-files.ts; Jouni, 2026-10-30).
 *   2026-10-27 — readManifest takes the newest copy of a current creator or admin (readOrganismMetaValue),
 *     and findWsEntry the registry copy that counts (workspaceRegistrations), not the first copy in store
 *     order (secaudit2026oct26, organism-meta-first-store-order-copy).
 *   2026-10-17 — SECURITY: shareGateDenied does not count a visitor from another node as signed in,
 *     so an 'account' share is this node's accounts only (plan doc-mvcn6c7e4e5q, V0.5).
 *   2026-10-16 — The public collectors are imported from services/workspace-public-collectors.ts,
 *     where they moved unchanged.
 *   2026-10-16 — readShareMeta, redactShare and memberRole delegate to services/workspace-share.ts,
 *     which the share MCP tool runs too; the share has end dates (`until`). An HTML page publishes
 *     under its own version window (services/page/html-page.ts htmlPageRetention).
 *   2026-10-16 — archiveHandler calls organismArchiveOp (services/organism-archive-op.ts), which holds
 *     the role rule, the target check, the fence, the archive and the timeline entry, so
 *     aimeat_organism_archive runs the same operation. No change to what the route answers (QA audit D2-08).
 *   v1.14.1 — 2026-10-13 — archiveHandler hands the session's scopes to the fenced-space rule: a
 *     session that covers organism:direct archives and brings back a record of a space that names
 *     extensions (ruled by the developer on 2026-10-13).
 *   v1.14.0 — 2026-10-13 — archiveHandler asks the fenced-space rule (services/place/fenced-space.ts) for a
 *     record or a space before it archives or brings back: a record space that names extensions
 *     takes that from an agent only through one of them (ruled by the developer on 2026-10-13).
 *   v1.13.3 — 2026-10-12 — The member consent's reach is `local`, the name `private` now has (Core 2026-11 AUTHZ-18).
 *   v1.13.2 — 2026-10-09 — The password gate admits a share token only when its password version
 *     matches the share's current password (secrets audit 2026-10-09, S-6).
 *   v1.13.1 — 2026-10-09 — archiveHandler asks archiveRoleOf (services/archive/archive.ts), the same rule
 *     ctx.workspace.archiveRecords asks. Same answer as memberRole for every caller.
 *   v1.13.0 — 2026-10-06 — publishDraftsBatch takes `opts`: `createOnly` refuses an id that already has
 *     a `.latest` (code EXISTS), `dryRun` decides every record and writes nothing. An expected version
 *     the caller names is held in every space, not only in a requires_expected_version space (code
 *     VERSION_CONFLICT). An id given twice is refused the second time (DUPLICATE_ID). The draft's
 *     provenance record travels to `.version.N` and `.latest`, as publishDraft carries it, and a direct
 *     value may name one (`aiProvenanceId`). Wish bulk-records-for-ai, 2026-10-06.
 *   v1.12.0 — 2026-09-29 — publishDraft and publishDraftsBatch schedule write-time classification of
 *     each published `.latest` (services/classification/classify-on-write.ts, TARGET-082 V3).
 *   v1.11.0 — 2026-09-29 — The share and member-record collectors moved to shared-public.ts
 *     (max-file-lines) and take the classification reader (TARGET-082).
 *   v1.10.2 — 2026-09-26 — The publisher's account and bareOwner come from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.10.1 — 2026-09-26 — publishDraftsBatch opens a document's embedded files to the workspace only
 *     for the records that passed their refusals, after the batch has written (secaudit 2026-09, N1).
 *   v1.10.0 — 2026-09-24 — canReadWs, readWsManifests, readWsManifestValue and readShareMeta read the
 *     copy that counts (services/workspace-meta.ts), and both publish paths take the space's settings
 *     from it; the first copy the store returned, or the freshest, had decided who reads and what is shared.
 *   v1.9.0 — 2026-09-13 — publishDraft and publishDraftsBatch REFUSE a space the workspace manifest
 *     does not declare (the developer's decision): `{ code: 'UNDECLARED_SPACE', refusal }`, returned
 *     before the scan, the image scoping or any write. The warning they carried is gone.
 *   v1.8.0 — 2026-09-13 — publishDraft and publishDraftsBatch return `warning` (UNDECLARED_SPACE) when
 *     the workspace manifest declares no space for the namespace: the record is stored and no
 *     workspace read lists it. The batch
 *     publish's schema violations carry path, rule and params, so they name the refused property.
 *   v1.7.0 — 2026-08-23 — Publishing consumes EVERY copy of the draft, not only the freshest one.
 *     A draft is stored under whoever wrote it, so a record an agent proposed and its owner then
 *     approved had two: the agent's under its GAII and the owner's under the GHII. Publishing
 *     deleted one, the other survived, and a workspace read renders `draft || latest` — so the
 *     record went on showing the PRE-DECISION value with an undecided badge for good. That is the
 *     documented agent pattern breaking: an agent writes drafts, the owner reviews and publishes,
 *     and the queue never empties. `.latest` already collapsed its forked copies; drafts did not.
 *   v1.6.0 — 2026-07-18 — collectWsRecords: the share-agnostic published-records collector; the public
 *     collector becomes a share-filter over it, and the new authenticated member-records route reads
 *     through it gated by canReadWs (one collection code path, two authz gates — no drift).
 *   v1.5.0 — 2026-07-17 — collectPublicRecords + PublicRecord type: the records-space analogue of
 *     collectPublicDocs, gated by the same meta.share, for the generic no-auth public-records read.
 *   v1.4.0 — 2026-07-16 — Version-bloat perf: publish/batch-publish/revert scans exclude `.version.N`
 *     rows in SQL (excludeVersionRows) and compute maxN value-free (workspace-versions) — historic
 *     full-copy values were loaded on every publish just to parse N out of the key names.
 *   v1.3.0 — 2026-07-16 — workspaceNamesByOrg (id→name registry map per org, same batched read) for the
 *     /waiting aggregate (Phase 3).
 *   v1.2.0 — 2026-07-16 — workspaceCountsByOrg batches the ?include=counts list view's per-organism
 *     registry scan into ONE cross-owner key-IN read (Phase 3).
 *   v1.1.0 — 2026-07-16 — canReadWs split into pure canReadWsManifest + a scan; readWsManifests batches
 *     the discovery list's per-workspace manifest scans into ONE cross-owner key-IN read (Phase 2 N×M).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/organisms.ts (max-file-lines)
 */
import { v4 as uuidv4 } from 'uuid';
import type { IncomingHttpHeaders } from 'node:http';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, MemoryRecord, SchemaRecord } from '../../../storage/interface.js';
import type { VerifiedToken } from '../../../auth/jwt.js';
import { verifyShareToken, shareTokenVersionOf } from '../../share/token.js';
import { emitMemoryWritten } from '../../event-bus.js';
import { ensureConsentGranted } from '../../consent/write.js';
import { normalizeDocValueImages, scopeDocImagesToWorkspace } from '../../record/doc-images.js';
import { scopeRecordFilesToWorkspace } from '../../record/record-files.js';
import { isGEAI, localAccountName } from '../../../utils/gaii.js';
import { readsAsWorkspaceCreator } from '../../place/meta-read.js';
import { isNodeAccount, isOrganismMember } from '../../audience.js';
import { authorizeRead, grantOwnerOf } from '../../access-guard.js';
import { ecoMayReadKey } from '../../ecosystem-record/access.js';
import { validateMemoryWrite, validateValueAgainstSchema, effectiveSchemaOf, explainStrictClose } from '../../schema-validator.js';
import { validateArchiveTarget } from '../../place/archive-target.js';
import { archivedRecords, isRecordArchived, RECORD_ARCHIVED } from '../../archive-record/state.js';
import { grantWorkspaceRole, revokeWorkspaceRole as revokeWsRoleSvc, listWorkspaceMemberRoles, type WsRole, type WsGrantSource, type WsMemberRole } from '../../place/roles.js';
import { listVersionRefs, versionRefsByBase, maxVersionOf, pruneVersionsAfterPublish, effectiveMaxVersions, versionRefsToPrune } from '../versions.js';
import { readPublishSpace, type UndeclaredSpaceRefusal } from '../../place/undeclared-space.js';
import { noteResultApproved } from '../../ai-permission/results.js';
import { readWorkspaceMetaRecord, registryEntriesOf, workspaceMetaReader, workspaceRegistrations } from '../../place/meta-read.js';
import { createPublicCollectors } from './public-collectors.js';
import { logger } from '../../../utils/logger.js';
import { classifyAfterWrite } from '../../classification/classify-on-write.js';

import { fresherRec, ownerGhiiOf, canWriteNamespaceRule, reopenRefusalOf, revertRecordToDraft, readOrganismConfig, readOrganismMetaValue } from '../../place/record-helpers.js';

// The share shapes live in routes/organisms/share-types.ts (a type-only import).
import type { ResolvedShare } from '../../../routes/organisms/share-types.js';
import { readShareMetaOf, redactShareOf, memberRoleOf } from '../share.js';
import { htmlPageRetention, isHtmlPageValue, schemaViewOfDocument } from '../../page/html-page.js';
import { recordMemoryTouch } from '../../value/write-tally-buffer.js';
import { checkMemoryQuotaAlarmFromTotals } from '../../quota/alarm.js';
import { valueBytes } from '../../value/signal-buffer.js';
import { holderLivingStatus } from '../../living/config-publish.js';
import { contentRiskAfterWrite } from '../../content/risk-intake.js';
import { binGoneRiskEntries, carryRiskEntries, copyRiskEntry, type HolderChange } from '../../content-record/risk-holder.js';
import { checkPublished, publishRiskEntries, type DraftPublish } from '../../content/risk-publish.js';
import { draftBindingOfRecord, readDraftBinding, sameDraftBinding, type DraftBinding } from '../../place/draft-binding.js';
import { decisionLogPrefix, gateDecisionId, pruneDecisionLog } from './decision-archive.js';
import {
  draftToPublish, firstPublishViolations, isFirstOfAnother, lostResult, namedVersionViolations, publishBatchUntilStored, publishUntilStored, storePublishes,
  type BatchAttempt, type BatchPublishItemResult, type LostPublish, type PublishRow,
} from '../internal/publish-store.js';
import { appOfWrite } from '../../app-record/app-space-identity.js';

export type OrganismGate = ReturnType<typeof createOrganismGate>;

export type { BatchPublishItemResult } from '../internal/publish-store.js';

/** The closure-bound helpers shared by every organism route group, MCP tool and service. Created once per router. */
export function createOrganismGate(config: AimeatConfig, storage: Storage) {
  // ── Gate primitive helpers ──

  // A consumed draft, and a published copy the publish removed under another holder, takes its content risk
  // entry with it into the bin: the workspace's record keeps the marks of each copy (content-record/risk-store.ts
  // homeOf). Housekeeping after the publish stood, so it never throws.
  const dropConsumedDraftMarks = async (goneKeys: string[]): Promise<void> => {
    if (!goneKeys.length) return;
    await binGoneRiskEntries(storage, config.nodeId, goneKeys).catch((e: unknown) =>
      logger.warn('publish: the content risk entry of a consumed draft stays', { error: String((e as Error)?.message ?? e) }));
  };
  // A published copy that moved to its person's identity keeps what was decided on its marks. Before the
  // new words are marked, and it never throws either.
  const carryPublishedMarks = async (moves: HolderChange[]): Promise<void> => {
    await carryRiskEntries(storage, config.nodeId, moves).catch((e: unknown) =>
      logger.warn('publish: the content risk entry stays with the copy under the earlier holder', { error: String((e as Error)?.message ?? e) }));
  };

  // Active membership keyed by bare owner name (or org agent) — returns { role } or null. The rule is
  // services/workspace/share.ts memberRoleOf, which the share MCP tool asks too.
  const memberRole = (req: { auth?: VerifiedToken }, organism: { agentGaiis: string[] }, id: string): Promise<string | null> =>
    memberRoleOf(storage, organism, id, { sub: req.auth!.sub, owner: req.auth!.owner });

  // Read the organism's manifest value (for gate policy): the newest copy of a current creator or
  // admin, as readOrganismConfig reads meta.config. The first copy in store order decided, whoever
  // wrote it and whatever their role now (secaudit2026oct26).
  const readManifest = (id: string): Promise<unknown> => readOrganismMetaValue(storage, id, 'meta.manifest');

  // Append a signed-by-convention decision-log entry (the audit/Prove trail), then bound the log so it
  // can't grow without limit. Every gate action (publish/batch-publish/auto-approve/gate-approval) writes
  // one of these `meta.decisions.gate-<uuid>` rows, a key no memory route writes; left uncapped a busy app
  // (e.g. a CRM publishing hundreds of records a day) fills the organism owner's memory quota with audit
  // rows that a record delete never touches. We keep the most recent `organismDecisionLogCap` entries per organism (0 = unlimited).
  const writeDecision = async (organismId: string, by: string, summary: string, refs: string[]): Promise<void> => {
    const did = gateDecisionId(uuidv4());
    const now = new Date().toISOString();
    const prefix = decisionLogPrefix(organismId);
    await storage.setMemory({
      key: `${prefix}${did}`,
      ownerGaii: by,
      value: { ts: now, kind: 'decision', by, summary, refs },
      visibility: 'private', tags: ['gate'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    await pruneDecisionLog(storage, config, organismId, prefix);
  };

  // Read the organism's runtime config entry (organism.{id}.meta.config) — UI-editable; absent = defaults.
  const readConfig = (organismId: string) => readOrganismConfig(storage, organismId);

  // Delegates to the module-level rule below, which the MCP workspace tools also use.
  const canWriteNamespace = canWriteNamespaceRule;

  // Publish a draft: snapshot organism.{id}.{ns}.{instance}.draft → a new .version.N and .latest.
  // Schema-validated (the draft must be a valid object). Returns the new version number.
  // TARGET-009 S1: expectedVersion carries the publisher's optimistic lock into the write guards
  // (a namespace with requires_expected_version refuses a publish that names none). A version that is
  // named is held in every space.
  // It consumes EVERY copy of the record's draft (publish-store.ts draftToPublish has the reason).

  /**
   * The ids among `instances` that have a draft in this space, from one key read that loads no value.
   * Every publish path asks it before the agent policy or the publish review gate files an approval:
   * a publish with no draft can only end in NO_DRAFT, so a person is never asked to approve it. One id
   * reads that draft's key alone; more read the space's keys once.
   */
  const draftedInstances = async (organismId: string, ws: string | undefined, namespace: string, instances: string[]): Promise<Set<string>> => {
    const prefix = `${ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`}.${namespace}.`;
    const keys = await storage.listMemoryKeysByPrefix(instances.length === 1 ? `${prefix}${instances[0]}.draft` : prefix);
    const wanted = new Set(instances);
    const found = new Set<string>();
    for (const { key } of keys) {
      if (!key.endsWith('.draft')) continue;
      const id = key.slice(prefix.length, -'.draft'.length);
      if (wanted.has(id)) found.add(id);
    }
    return found;
  };

  /**
   * Whether a reopen of this record can happen: null when it has a published state (`.latest`, or the
   * bare key when there is none) and no `.draft`, else the refusal revertRecordToDraft would give. It
   * reads what that function reads (record-helpers.ts reopenRefusalOf). A caller that gets a refusal
   * answers it and stops: it never goes on to reopen without the act it did not name to the agent
   * policy (draftedInstances says why that act is named only for what can happen).
   */
  const reopenRefusal = (organismId: string, ws: string | undefined, namespace: string, instance: string): Promise<'DRAFT_EXISTS' | 'NO_LATEST' | null> =>
    reopenRefusalOf(storage, organismId, ws, namespace, instance);

  /**
   * The draft a publish of this record would take, as publishDraft picks it (the freshest copy): who
   * holds it, its version and the digest of its value. A publish approval stores it when it is
   * filed, so the approval publishes only the draft the approver was asked about (unit review
   * 2026-12-10, F-9d2fa4f7f9). Null when there is no draft.
   */
  const draftBinding = (organismId: string, ws: string | undefined, namespace: string, instance: string): Promise<DraftBinding | null> =>
    readDraftBinding(storage, `${ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`}.${namespace}.${instance}`);

  const publishDraft = (
    organismId: string, ws: string | undefined, namespace: string, instance: string, publisher: string,
    expectedVersion?: number | null,
    // The draft an approval was filed for (draftBinding): another draft is not published.
    expectDraft?: DraftBinding | null,
  ) => publishUntilStored({ storage, config }, instance, (earlier, reads) => publishOnce(organismId, ws, namespace, instance, publisher, expectedVersion, expectDraft, earlier, reads));

  // One attempt: `lost` when another publish of the record was stored after this one had read it.
  const publishOnce = async (
    organismId: string, ws: string | undefined, namespace: string, instance: string, publisher: string,
    expectedVersion: number | null | undefined, expectDraft: DraftBinding | null | undefined, earlier: LostPublish | undefined, reads: (draft: MemoryRecord) => void,
  ): Promise<{ lost: LostPublish } | { ok: true; version: number; skipped?: boolean } | { ok: false; code: 'NO_DRAFT' | 'INVALID' | 'DRAFT_CHANGED' | 'ARCHIVED'; violations?: unknown } | { ok: false; code: 'UNDECLARED_SPACE'; refusal: UndeclaredSpaceRefusal }> => {
    const wsRoot = ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`;
    const base = `${wsRoot}.${namespace}.${instance}`;
    const ownerGhii = ownerGhiiOf(publisher);
    // A space the workspace manifest does not declare is refused first, before the image scoping
    // below changes a single file's visibility (the developer's decision, 2026-09-13).
    const { ot: pubOt, refusal } = await readPublishSpace(storage, organismId, ws, namespace, { nodeId: config.nodeId });
    if (refusal) return { ok: false, code: 'UNDECLARED_SPACE', refusal };
    // Value-free version handling: skip `.version.N` rows in the scan (their full values were loaded
    // just to find maxN) — the version numbers come from the key names alone (listVersionRefs below).
    const { items } = await storage.listAllMemory({ prefix: `${base}.`, limit: 2000, excludeVersionRows: true });
    const { draft, copies } = draftToPublish(items, base, earlier);
    // The scan above leaves archived rows out: without this an archived record looked like a new one, and
    // the publish replaced its value and its `.version.1`. Before the draft: its draft is archived with it.
    if (!items.some(r => r.key === `${base}.latest`) && await isRecordArchived(storage, base)) return { ok: false, code: 'ARCHIVED' };
    if (!draft) return { ok: false, code: 'NO_DRAFT' };
    reads(draft);
    if (expectDraft && !sameDraftBinding(draftBindingOfRecord(draft), expectDraft)) return { ok: false, code: 'DRAFT_CHANGED' };

    // Scope embedded document images to this workspace (members-only) + rewrite to /v1/pub before the
    // draft becomes the published copy — so a shared doc's images load for members without going public.
    // The URLs are rewritten with NO workspaceRef, so nothing is opened yet: passing it makes every
    // embedded file readable by the workspace's members as a side effect, and the line below can
    // still refuse the publish. Same ordering defect as the draft door, same fix (doc-images.ts
    // scopeDocImagesToWorkspace). The rewritten URL is identical either way.
    let draftValue = await normalizeDocValueImages(storage, config, draft.value, localAccountName(ownerGhii));

    // An HTML page is checked without the node's own page fields (services/page/html-page.ts).
    const docSpace = pubOt?.mode === 'document' || (!pubOt?.mode && pubOt?.kind === 'document');
    const validation = await validateMemoryWrite(`${base}.latest`, schemaViewOfDocument(draftValue, docSpace), storage, { viaPublish: true, expectedVersion });
    if (!validation.valid) return { ok: false, code: 'INVALID', violations: validation.errors };

    // Past every refusal, once the document is published: its images are scoped to the members who can
    // read it, and every file it links; only what the publisher controls (services/record/record-files.ts).
    const openFiles = async (): Promise<void> => {
      if (!ws) return;
      const writer = { principal: publisher, ownerName: localAccountName(ownerGhii), ownerGhii };
      await scopeDocImagesToWorkspace(storage, config, draftValue, writer, `${organismId}/${ws}`);
      await scopeRecordFilesToWorkspace(storage, draftValue, writer, `${organismId}/${ws}`);
    };

    const versionRefs = await listVersionRefs(storage, base);
    const maxN = maxVersionOf(versionRefs);
    const now = new Date().toISOString();
    const vis = draft.visibility;
    const tags = draft.tags ?? [];
    const seen = items.filter(r => r.key === `${base}.latest`);
    const existingLatest = seen.reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null);
    // A living config published over by another account keeps its holder's status (pause, retirement,
    // pulse count, cadence clock): services/living/config-publish.ts.
    if (existingLatest) draftValue = holderLivingStatus(`${base}.latest`, draftValue, existingLatest.value, ownerGhii, ownerGhiiOf(existingLatest.ownerGaii));

    // Change-guard: an unchanged re-publish (contract agents re-publish the same draft on every poll
    // cycle) must NOT append a byte-identical .version.N. Consume the draft and return without touching
    // .latest or firing the Tracked-Response side effect.
    if (existingLatest && JSON.stringify(existingLatest.value) === JSON.stringify(draftValue)) {
      await openFiles();
      await storePublishes(storage, `${wsRoot}.${namespace}.`, [], { consume: copies, forGood: false });
      await dropConsumedDraftMarks([`${base}.draft`]);
      return { ok: true, version: maxN, skipped: true };
    }
    // A version the caller named is held in every space, as the batch holds it.
    const movedOn = namedVersionViolations(instance, expectedVersion, existingLatest);
    if (movedOn) return { ok: false, code: 'INVALID', violations: movedOn };
    if (existingLatest && isFirstOfAnother(earlier, existingLatest, ownerGhii)) return { ok: false, code: 'INVALID', violations: firstPublishViolations(instance, existingLatest) };
    // Honour the manifest's `versioned` flag (default true): a `versioned:false` space (e.g. a request
    // queue) keeps only .latest — no immutable per-publish history.
    const versioned = pubOt?.versioned !== false;
    const n = maxN + 1;

    // TARGET-058. Publishing MOVES the content, so the statement about how it was made moves with
    // it. Without this the draft carried a provenance record and `.latest` — the copy the workspace
    // read serves and the visible label is rendered from — carried none, so publishing was where an
    // agent-written record quietly became origin-unstated.
    //
    // Carried, not re-minted: the record says how the content was MADE, and publishing does not
    // change that. One caveat worth stating rather than hiding — normalizeDocValueImages() above may
    // have rewritten embedded image URLs, so on those documents the record's `contentHash` describes
    // the draft bytes rather than the published ones. The authorship statement stays true; only the
    // byte-level detection join is approximate, and re-minting here would have to invent a
    // declaration nobody made.
    const provenanceId = draft.aiProvenanceId ?? undefined;
    const writtenByApp = draft.writtenByApp ?? await appOfWrite(storage, config.nodeId);
    // .latest (current state) is owned by a member's GHII — ONE owner per key, so it never forks into
    // per-agent duplicates a read then has to disambiguate. Preserve the record's existing owner
    // (normalised to their GHII — never a raw agent GAII); a brand-new record is owned by the publisher's
    // GHII. The immutable .version.N below keeps the publisher's attribution. storePublishes removes any
    // copy of .latest left under another identity, and the draft: it was the proposal-for-publishing; now
    // it's a frozen version + the new .latest. Re-editing the published instance starts a fresh draft.
    const latestOwner = existingLatest ? ownerGhiiOf(existingLatest.ownerGaii) : ownerGhii;
    // What was decided on the draft's words goes to the published record before the words do.
    const risk = await publishRiskEntries({ storage, config }, [{
      draft: { owner: draft.ownerGaii, key: draft.key, value: draft.value },
      latest: { key: `${base}.latest`, ...(existingLatest ? { from: existingLatest.ownerGaii } : {}), to: latestOwner, value: draftValue },
    }]);

    // The version copy (`.version.N`), .latest and the consumed draft in one transaction, as the batch writes
    // them: a failure between the two left a version of words that were never published. Not stored when
    // another publish got to the record after the scan above: the caller decides again on what stands.
    const row: PublishRow = {
      latest: {
        key: `${base}.latest`, ownerGaii: latestOwner, value: draftValue,
        ...(provenanceId ? { aiProvenanceId: provenanceId } : {}), ...(writtenByApp ? { writtenByApp } : {}),
        visibility: vis, tags, ttlHours: null,
        version: (existingLatest?.version ?? 0) + 1,
        createdAt: existingLatest?.createdAt ?? now, updatedAt: now,
      },
      ...(versioned ? { version: {
        key: `${base}.version.${n}`, ownerGaii: publisher, value: draftValue,
        ...(provenanceId ? { aiProvenanceId: provenanceId } : {}), ...(writtenByApp ? { writtenByApp } : {}),
        visibility: vis, tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now,
      } } : {}),
      seen, drafts: copies,
    };
    const lost = await risk.write(() => storePublishes(storage, `${wsRoot}.${namespace}.`, [row], { consume: [], forGood: false }));
    if (lost.size) {
      await risk.takeBack(lost);
      return { lost: { first: !existingLatest, from: { draft, copies } } };
    }
    await openFiles();
    // Retention: prune history beyond the space's window (append-only spaces never pruned). An HTML page
    // keeps at most five: it can fill a whole memory value, and every version is a full copy. After the
    // transaction, not in it: on PostgreSQL a prune that fails there would undo the publish.
    if (versioned) await pruneVersionsAfterPublish(storage, config, { refs: versionRefs, publishedN: n, ot: docSpace && isHtmlPageValue(draftValue) ? htmlPageRetention(pubOt, config) : pubOt });
    if (existingLatest) await carryPublishedMarks([{ key: `${base}.latest`, from: existingLatest.ownerGaii, to: latestOwner }]);
    // Who wrote it, as every memory write door records: the publisher, which may be a member of
    // another account writing over the holder's record (the living pulse reads this; secaudit2026nov02d).
    recordMemoryTouch({ ownerGaii: latestOwner, key: `${base}.latest`, writerPrincipal: publisher, kind: 'write', bytes: valueBytes(draftValue) });
    // Memory Contracts (reactive): publishing a watched record fires Tracked Response evaluation
    // (gated O(1) on the track-registry in the subscriber).
    emitMemoryWritten(latestOwner, `${base}.latest`, undefined, publisher);
    // Write-time classification of the published record (TARGET-082 V3): scheduled, never awaited.
    classifyAfterWrite({ storage, config }, latestOwner, `${base}.latest`, draftValue);
    // A shared write: the content risk marks, when its writer (the draft's author) is not the
    // workspace's owner; risk-intake.ts decides that, off this call. A draft that was held or released
    // has decided it already (content/risk-publish.ts).
    checkPublished({ storage, config }, { kind: 'memory', owner: latestOwner, key: `${base}.latest` },
      risk.checks.get(`${base}.latest`), draft.ownerGaii || publisher);
    // A person's publish of what an AI drafted, where a permission to use AI is written down.
    void noteResultApproved(storage, { orgId: organismId, ws: ws ?? null, writer: draft.ownerGaii, statement: provenanceId, approver: publisher, what: namespace });
    await dropConsumedDraftMarks([`${base}.draft`, ...(seen.some(r => r.ownerGaii !== latestOwner) ? [`${base}.latest`] : [])]);
    // The memory bands for whoever now holds the new keys; the publish asks no ceiling, so it is the
    // only place they hear the account filling. Never awaited, never fails the publish.
    void checkMemoryQuotaAlarmFromTotals(config, storage, versioned ? [publisher, latestOwner] : [latestOwner]);
    return { ok: true, version: n };
  };

  // BATCH publish (data-access redesign, Phase 2): publish MANY drafts in ONE workspace+namespace as one
  // operation. Semantics are byte-for-byte those of publishDraft above — schema/write-guard validation
  // (viaPublish + optimistic lock), the `versioned` flag, the unchanged-republish change-guard, the
  // .version.N (publisher-owned) + .latest (GHII-owned) attribution, the collapse of forked .latest
  // copies, and draft consumption — but the shared reads are amortised (ONE namespace scan + ONE manifest
  // read for the whole batch) and the writes/deletes are committed together (ONE bulkSetMemory + ONE
  // bulkDeleteMemory), instead of the per-record scan + individual setMemory/deleteMemory pipeline that a
  // 520-record CADENCE import ran as ~11k separate operations. Auth (membership, meta.* role, archive,
  // publish gate) is publishRecordsBatchOp's (services/workspace/tool-ops.ts), which the batch route
  // and ctx.workspace.publishRecords both call; this is the data operation.
  const publishDraftsBatch = async (
    organismId: string, ws: string | undefined, namespace: string, instances: string[], publisher: string,
    expectedVersions?: Record<string, number | null>,
    // DRAFT-LESS import: when a value is supplied per instance, publish it DIRECTLY (no draft to read or
    // consume). An import has the final values, so this collapses N draft-writes + N publishes into ONE
    // request. Interactive edits still use the draft flow (no directValues).
    directValues?: Record<string, { value: unknown; visibility?: MemoryRecord['visibility']; aiProvenanceId?: string }>,
    // createOnly: refuse an id that already has a .latest (an import that must not overwrite).
    // dryRun: decide every record exactly as a real run would, then write nothing and emit nothing.
    // bindLinkedFiles: false leaves the files a value links as they are. A public form passes it,
    // because the value is a visitor's text and the publisher is the form's owner: binding opened the
    // owner's private files to the workspace on a stranger's word (unit review 2026-12-10,
    // X-7e6a6818e3, F-6c30a43fe7). Default true: a member's own publish opens what they link.
    // fromOutside: a program or a visitor sent the values (an incoming webhook, a public form), so their
    // content risk marks are made at the intake point, on the record as it is held after the publish.
    // unnamed: the publisher did not act (fromOutside means it too), so the write event names nobody.
    opts?: { createOnly?: boolean; dryRun?: boolean; bindLinkedFiles?: boolean; fromOutside?: boolean; unnamed?: boolean },
  ): Promise<{ results: BatchPublishItemResult[]; refusal?: UndeclaredSpaceRefusal }> =>
    publishBatchUntilStored({ storage, config }, instances, (ids, earlier) => publishBatchOnce(organismId, ws, namespace, ids, publisher, expectedVersions, directValues, opts, earlier));

  // One attempt: a record another publish was stored for after the scan is in `lost`, and the others are stored.
  const publishBatchOnce = async (
    organismId: string, ws: string | undefined, namespace: string, instances: string[], publisher: string,
    expectedVersions: Record<string, number | null> | undefined,
    directValues: Record<string, { value: unknown; visibility?: MemoryRecord['visibility']; aiProvenanceId?: string }> | undefined,
    opts: { createOnly?: boolean; dryRun?: boolean; bindLinkedFiles?: boolean; fromOutside?: boolean; unnamed?: boolean } | undefined,
    earlier: ReadonlyMap<string, LostPublish>,
  ): Promise<BatchAttempt<UndeclaredSpaceRefusal>> => {
    const wsRoot = ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`;
    const ownerGhii = ownerGhiiOf(publisher);
    const nsPrefix = `${wsRoot}.${namespace}.`;
    // ONE manifest read (`versioned`, the UNDECLARED_SPACE refusal) + ONE scan of the namespace for the
    // entire batch. The whole batch is one namespace, so an undeclared space refuses all of it, before
    // the scan and before any record is touched (the developer's decision, 2026-09-13).
    const { ot: pubOt, refusal } = await readPublishSpace(storage, organismId, ws, namespace, { nodeId: config.nodeId });
    if (refusal) return { results: [], refusal, lost: new Map() };
    // excludeVersionRows: the batch needs each record's .draft/.latest VALUES but only the version
    // NUMBERS — those come from ONE value-free key scan (versionRefsByBase below).
    const { items: allRows } = await storage.listAllMemory({ prefix: nsPrefix, limit: 100000, excludeVersionRows: true });
    const versionsByBase = await versionRefsByBase(storage, nsPrefix);
    const versioned = pubOt?.versioned !== false;
    // Retention window for this namespace (0 = keep all; append-only spaces resolve to 0).
    const pruneWindow = effectiveMaxVersions(config, pubOt);
    const docSpace = pubOt?.mode === 'document' || (!pubOt?.mode && pubOt?.kind === 'document');

    // AMORTISE the per-record validation: the write-guard policy and the applicable schema are the SAME
    // for every record in one namespace, so resolve them ONCE (was a manifest read + a .latest read + a
    // schema lookup PER record inside validateMemoryWrite — O(N) storage round-trips that dominated the
    // publish; the batch already holds each record's existing .latest from the namespace scan above). The
    // policy comes straight off the objectType we already read — no second manifest scan.
    const policy = pubOt && (pubOt.create_only === true || pubOt.requires_expected_version === true)
      ? { createOnly: pubOt.create_only === true, requiresExpectedVersion: pubOt.requires_expected_version === true }
      : null;
    // The lock that governs each record's own key, as a single publish finds it (validateMemoryWrite):
    // one record's key can fall under a more specific lock than another's, so the first record's lock
    // does not decide the batch (unit review 2026-12-10, F-2af498464b). The lock set is cached in
    // memory by the storage, and each lock is compiled once per batch. The lock's mode is applied by
    // the one function the single write uses (effectiveSchemaOf), so a batch and a single publish
    // refuse the same fields and explain a strict lock the same way.
    const compiled = new Map<string, { rec: SchemaRecord; schema: Record<string, unknown> }>();
    const lockFor = async (key: string): Promise<{ rec: SchemaRecord; schema: Record<string, unknown> } | null> => {
      const rec = await storage.findApplicableSchema(key);
      if (!rec) return null;
      const id = `${rec.applyTo}:${rec.keyPattern}`;
      let hit = compiled.get(id);
      if (!hit) { hit = { rec, schema: effectiveSchemaOf(rec) }; compiled.set(id, hit); }
      return hit;
    };

    const now = new Date().toISOString();
    // The records to store, by their id, and the drafts whose words are published already.
    const toStore = new Map<string, PublishRow>();
    const toConsume: MemoryRecord[] = [];
    const lostOf = new Map<string, LostPublish>();
    const toEmit: Array<{ owner: string; key: string; value: unknown; writer: string; statement?: string }> = [];
    const toCarry: HolderChange[] = [];
    // The published drafts, whose content risk entries go to the published records (content/risk-publish.ts).
    const fromDrafts: DraftPublish[] = [];
    // The published records whose words came from outside, each under whoever holds it.
    const arrived: Array<{ owner: string; key: string }> = [];
    // The values of the records that passed every refusal, whose embedded files are opened to the
    // workspace's members once the batch has written (see the loop).
    const toScope: Array<{ key: string; value: unknown }> = [];
    const results: BatchPublishItemResult[] = [];
    // The archived records among the ids with no active published copy (see publishDraft); one read.
    const published = new Set(allRows.filter(r => r.key.endsWith('.latest')).map(r => r.key));
    const sealed = await archivedRecords(storage, instances.map(i => `${nsPrefix}${i}`).filter(b => !published.has(`${b}.latest`)));
    // An id given twice in one batch would write the same version key twice in one bulk write; the
    // first occurrence is decided, every later one is refused.
    const seen = new Set<string>();

    const byApp = await appOfWrite(storage, config.nodeId);
    for (const instance of instances) {
      if (seen.has(instance)) {
        results.push({ instance, ok: false, code: 'DUPLICATE_ID', violations: [{ message: `id "${instance}" appears more than once in this batch; only its first occurrence was decided`, path: '/' }] });
        continue;
      }
      seen.add(instance);
      const base = `${nsPrefix}${instance}`;
      const items = allRows.filter(r => r.key === base || r.key.startsWith(`${base}.`));
      // Draft-less import: use the supplied value as the source; else read the record's .draft.
      const direct = directValues && Object.hasOwn(directValues, instance) ? directValues[instance] : undefined;
      const fromDraft = draftToPublish(items, base, earlier.get(instance));
      const draft = direct
        ? { value: direct.value, ownerGaii: publisher, visibility: (direct.visibility ?? 'owner') as MemoryRecord['visibility'], tags: [] as string[], aiProvenanceId: direct.aiProvenanceId, writtenByApp: byApp }
        : fromDraft.draft;
      if (sealed.has(base)) { results.push({ instance, ok: false, code: 'ARCHIVED', violations: [{ message: RECORD_ARCHIVED, path: '/' }] }); continue; }
      if (!draft) { results.push({ instance, ok: false, code: 'NO_DRAFT' }); continue; }
      // The statement about how the content was made travels with it, as publishDraft carries it.
      const provenanceId = draft.aiProvenanceId ?? undefined;
      const copies = items.filter(r => r.key === `${base}.latest`);
      const existingLatestEarly = copies.reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null);
      // createOnly is the CALLER's demand for this batch, so it is decided before the change-guard: an
      // identical record that already exists is still a record that exists.
      if (opts?.createOnly && existingLatestEarly) {
        results.push({ instance, ok: false, code: 'EXISTS', violations: [{ schema_rule: 'create_only', message: `record "${instance}" already exists (version ${existingLatestEarly.version}); create-only refused it, nothing was written`, path: '/' }] });
        continue;
      }
      // The URLs are rewritten with NO workspaceRef, so nothing is opened yet: passing it makes every
      // embedded file readable by the workspace's members as a side effect, and this record's own
      // refusals below (append-only, expected version, schema) can still refuse it. Opened after the
      // batch has written, for the records that passed, as publishDraft does (N1).
      const normalized = await normalizeDocValueImages(storage, config, draft.value, localAccountName(ownerGhii));
      const expectedVersion = expectedVersions && Object.hasOwn(expectedVersions, instance) ? expectedVersions[instance] : null;

      const maxN = maxVersionOf(versionsByBase.get(base) ?? []);
      const existingLatest = existingLatestEarly;
      // As publishDraft: a living config published over by another account keeps its holder's status.
      const draftValue = existingLatest
        ? holderLivingStatus(`${base}.latest`, normalized, existingLatest.value, ownerGhii, ownerGhiiOf(existingLatest.ownerGaii))
        : normalized;
      const vis = draft.visibility;
      const tags = draft.tags ?? [];

      // Change-guard: an unchanged re-publish just consumes the draft (no new version/latest, no side
      // effect). Runs FIRST — a byte-identical write is never a guard conflict (mirrors checkWriteGuard).
      if (existingLatest && JSON.stringify(existingLatest.value) === JSON.stringify(draftValue)) {
        if (!direct) toConsume.push(...fromDraft.copies);
        toScope.push({ key: `${base}.latest`, value: draftValue });
        if (opts?.fromOutside) arrived.push({ owner: existingLatest.ownerGaii, key: `${base}.latest` });
        results.push({ instance, ok: true, version: maxN, skipped: true });
        continue;
      }
      // Write-guard (in-memory, from the ONCE-loaded policy + the already-loaded existingLatest) — same
      // decisions checkWriteGuard makes, without the per-record manifest + .latest reads.
      if (policy) {
        if (policy.createOnly && existingLatest) {
          results.push({ instance, ok: false, code: 'INVALID', violations: [{ schema_rule: 'write_guard_conflict', message: `record "${instance}" already exists in append-only namespace "${namespace}"`, path: '/' }] });
          continue;
        }
        if (policy.requiresExpectedVersion) {
          const badNew = !existingLatest && expectedVersion != null && expectedVersion !== 0;
          const badMissing = existingLatest && expectedVersion == null;
          const badMismatch = existingLatest && expectedVersion != null && expectedVersion !== existingLatest.version;
          if (badNew || badMissing || badMismatch) {
            results.push({ instance, ok: false, code: 'INVALID', violations: [{ schema_rule: badMissing ? 'write_guard_version_required' : 'write_guard_version_mismatch', message: `expected_version does not match for "${instance}" (current ${existingLatest?.version ?? 0})`, path: '/' }] });
            continue;
          }
        }
      }
      // An expected version the caller NAMED is a compare-and-swap in every space, not only in a
      // requires_expected_version one: 0 means "must not exist yet", N means "must be at version N".
      // null, or no entry, names no expectation.
      if (typeof expectedVersion === 'number' && !policy?.requiresExpectedVersion) {
        const current = existingLatest?.version ?? 0;
        if (current !== expectedVersion) {
          results.push({ instance, ok: false, code: 'VERSION_CONFLICT', violations: [{ schema_rule: 'expected_version', message: `expected version ${expectedVersion} for "${instance}", current is ${current}; nothing was written, read it again and retry`, path: '/' }] });
          continue;
        }
      }
      if (existingLatest && isFirstOfAnother(earlier.get(instance), existingLatest, ownerGhii)) {
        results.push({ instance, ok: false, code: 'VERSION_CONFLICT', violations: firstPublishViolations(instance, existingLatest) });
        continue;
      }
      // Schema: the lock of this record's own key, compiled once per lock.
      const lock = await lockFor(`${base}.latest`);
      if (lock) {
        // An HTML page is checked without the node's own page fields (services/page/html-page.ts).
        const sv = validateValueAgainstSchema(schemaViewOfDocument(draftValue, docSpace), lock.schema);
        if (!sv.ok) {
          const violations = sv.violations ? explainStrictClose(sv.violations, lock.rec) : (sv.errors ?? []).map(m => ({ message: m }));
          results.push({ instance, ok: false, code: 'INVALID', violations }); continue;
        }
      }
      const n = maxN + 1;
      // Retention: history rows beyond the window ride the batch's ONE bulk delete; an HTML page keeps at most five.
      const window = docSpace && isHtmlPageValue(draftValue) ? effectiveMaxVersions(config, htmlPageRetention(pubOt, config)) : pruneWindow;
      // .latest is owned by a member GHII (never a raw agent GAII) — ONE owner per key. A brand-new
      // record is owned by the publisher's GHII; an existing one keeps its (GHII-normalised) owner. The
      // explicit version is what setMemory INSERTs; on an in-place UPDATE setMemory recomputes it — same
      // as publishDraft, since bulkSetMemory reuses setMemory verbatim.
      const latestOwner = existingLatest ? ownerGhiiOf(existingLatest.ownerGaii) : ownerGhii;
      const writtenByApp = draft.writtenByApp ?? byApp;
      const written = { value: draftValue, ...(provenanceId ? { aiProvenanceId: provenanceId } : {}), ...(writtenByApp ? { writtenByApp } : {}), visibility: vis, tags, ttlHours: null, updatedAt: now };
      // With it go (storePublishes): any .latest copy under a DIFFERENT owner (single-owner key), and EVERY
      // copy of the draft (none for a direct import).
      toStore.set(instance, {
        latest: { ...written, key: `${base}.latest`, ownerGaii: latestOwner, version: (existingLatest?.version ?? 0) + 1, createdAt: existingLatest?.createdAt ?? now },
        ...(versioned ? { version: { ...written, key: `${base}.version.${n}`, ownerGaii: publisher, version: 1, createdAt: now }, prune: versionRefsToPrune(versionsByBase.get(base) ?? [], n, window) } : {}),
        seen: copies, drafts: direct ? [] : fromDraft.copies,
      });
      lostOf.set(instance, { first: !existingLatest, ...(!direct && fromDraft.draft ? { from: { draft: fromDraft.draft, copies: fromDraft.copies } } : {}) });
      if (existingLatest) toCarry.push({ key: `${base}.latest`, from: existingLatest.ownerGaii, to: latestOwner });
      if (!direct) {
        fromDrafts.push({
          draft: { owner: draft.ownerGaii, key: `${base}.draft`, value: draft.value },
          latest: { key: `${base}.latest`, ...(existingLatest ? { from: existingLatest.ownerGaii } : {}), to: latestOwner, value: draftValue },
        });
      }
      // The writer the content risk reads is the draft's author, as publishDraft names it (F-4c5000ef59).
      toEmit.push({ owner: latestOwner, key: `${base}.latest`, value: draftValue, writer: draft.ownerGaii || publisher, ...(provenanceId && !direct ? { statement: provenanceId } : {}) });
      if (opts?.fromOutside) arrived.push({ owner: latestOwner, key: `${base}.latest` });
      toScope.push({ key: `${base}.latest`, value: draftValue });
      results.push({ instance, ok: true, version: n });
    }
    // A dry run has decided every record; it stops before the first write.
    if (opts?.dryRun) return { results, lost: new Map() };

    // ONE bulk upsert (every version + latest), then ONE bulk delete (consumed drafts + collapsed
    // copies) — both inside ONE transaction. Publishing a record writes its new version, moves
    // .latest, prunes history past the retention window and consumes the draft; a failure between
    // those left a version with no .latest, or a consumed draft whose publish never landed.
    // A record another publish got to after the scan is not stored, and only that one.
    const risk = await publishRiskEntries({ storage, config }, fromDrafts);
    const rows = [...toStore.values()];
    const lostKeys = rows.length || toConsume.length
      ? await risk.write(() => storePublishes(storage, nsPrefix, rows, { consume: toConsume, forGood: true })) : new Set<string>();
    if (lostKeys.size) await risk.takeBack(lostKeys);
    const stored = (at: { key: string }): boolean => !lostKeys.has(at.key);
    if (rows.length || toConsume.length) {
      await carryPublishedMarks(toCarry.filter(stored));
      const done = rows.filter(r => stored(r.latest));
      await dropConsumedDraftMarks([...new Set([...toConsume, ...done.flatMap(r => [...r.drafts, ...r.seen.filter(c => c.ownerGaii !== r.latest.ownerGaii)])].map(r => r.key))]);
    }
    // Past every refusal and the write: the published documents' images may now be scoped to the
    // members who can read them. A record the batch refused opens nothing.
    const batchWriter = { principal: publisher, ownerName: localAccountName(ownerGhii), ownerGhii };
    if (ws && opts?.bindLinkedFiles !== false) for (const { value: v } of toScope.filter(stored)) {
      await scopeDocImagesToWorkspace(storage, config, v, batchWriter, `${organismId}/${ws}`);
      await scopeRecordFilesToWorkspace(storage, v, batchWriter, `${organismId}/${ws}`);
    }
    // Fire Tracked-Response evaluation for each published record (gated O(1) in the subscriber).
    // ...and schedule write-time classification of each (TARGET-082 V3), never awaited.
    for (const e of toEmit.filter(stored)) {
      recordMemoryTouch({ ownerGaii: e.owner, key: e.key, writerPrincipal: publisher, kind: 'write', bytes: valueBytes(e.value) });
      emitMemoryWritten(e.owner, e.key, undefined, opts?.fromOutside || opts?.unnamed ? undefined : publisher);
      classifyAfterWrite({ storage, config }, e.owner, e.key, e.value);
      if (!opts?.fromOutside) checkPublished({ storage, config }, { kind: 'memory', owner: e.owner, key: e.key }, risk.checks.get(e.key), e.writer);
      void noteResultApproved(storage, { orgId: organismId, ws: ws ?? null, writer: e.writer, statement: e.statement, approver: publisher, what: namespace });
    }
    for (const at of arrived.filter(stored)) contentRiskAfterWrite({ storage, config }, { kind: 'memory', ...at }, { point: 'intake' });
    // The memory bands for every principal the batch wrote keys for (see publishDraft).
    const wrote = rows.filter(r => stored(r.latest)).flatMap(r => [...(r.version ? [r.version.ownerGaii] : []), r.latest.ownerGaii]);
    if (wrote.length) void checkMemoryQuotaAlarmFromTotals(config, storage, wrote);
    const lost = new Map([...toStore].filter(([, r]) => !stored(r.latest)).map(([id]) => [id, lostOf.get(id)!]));
    return { results: results.map(r => (r.ok && lost.has(r.instance) ? lostResult(r.instance) : r)), lost };
  };

  // Reopen a published record for editing (copy .latest → .draft): ./organism-record-helpers.ts
  // revertRecordToDraft, moved there unchanged on 2026-09-13 (max-file-lines). Reopening WRITES a
  // draft, so a space the manifest does not declare is refused here first, as a publish is.
  const revertToDraft = async (
    organismId: string, ws: string | undefined, namespace: string, instance: string, reverter: string,
  ): Promise<{ ok: true } | { ok: false; code: 'NO_LATEST' | 'DRAFT_EXISTS' } | { ok: false; code: 'UNDECLARED_SPACE'; refusal: UndeclaredSpaceRefusal }> => {
    const { refusal } = await readPublishSpace(storage, organismId, ws, namespace);
    if (refusal) return { ok: false, code: 'UNDECLARED_SPACE', refusal };
    const done = await revertRecordToDraft(storage, organismId, ws, namespace, instance, reverter);
    if (!done.ok) return done;
    // The draft has the published words under another holder: what holds them back holds the draft too.
    await copyRiskEntry(storage, config.nodeId, done.from, done.to).catch((e: unknown) =>
      logger.warn('revert: the draft has no content risk entry of its own', { error: String((e as Error)?.message ?? e) }));
    return { ok: true };
  };

  // ── Workspace access (per-workspace, creator-controlled, consent-backed) ──

  const wsRegPrefix = (id: string) => `organism.${id}.meta.workspaces`;
  const bareOwner = (gaii: string) => localAccountName(gaii);

  /** Find a workspace's registry entry across every member's registry (one key per owner): the copy
   *  that counts (services/place/meta-read.ts workspaceRegistrations), never the first in store
   *  order, which let a since-demoted admin's copy name its writer the creator (secaudit2026oct26). */
  const findWsEntry = async (id: string, ws: string): Promise<{ id: string; name?: string; createdBy?: string; createdAt?: string; ownerGaii: string } | null> => {
    const reg = (await workspaceRegistrations(storage, id, { archived: 'exclude' })).get(ws);
    return reg ? { ...reg.entry, ownerGaii: reg.record.ownerGaii } : null;
  };

  /** The read-authz decision for a workspace given its ALREADY-FETCHED manifest record (or null when the
   *  workspace has no manifest). Factored out of {@link canReadWs} so a batch caller resolving N
   *  workspaces from ONE cross-owner multi-key read and the single-ws caller share ONE authz code path —
   *  no drift. For a GEAI (callerGaii is the eco: sub, unchanged by resolveIdentity) a matching 'read'
   *  data-area grant is also required — model A / strict, so a GEAI riding its owner's membership honours
   *  the owner-selected read scope. */
  const canReadWsManifest = async (callerGaii: string, manKey: string, man: MemoryRecord | null): Promise<boolean> => {
    if (!man) return false;
    let allowed: boolean;
    const orgOfKey = /^organism\.([^.]+)\./.exec(manKey)?.[1] ?? '';
    const wsOfKey = /^organism\.[^.]+\.w\.([^.]+)\./.exec(manKey)?.[1] ?? null;
    if (await readsAsWorkspaceCreator(storage, orgOfKey, man, callerGaii)) {
      allowed = true;
    } else {
      // A grant is read where it is filed: under the organism when it holds the workspace (grantOwnerOf).
      const owner = await grantOwnerOf(storage, orgOfKey, wsOfKey, man, config.nodeId);
      const d = await authorizeRead(storage, config, { ownerGaii: owner, accessorGaii: callerGaii, resourceKey: man.key, visibility: man.visibility, groupId: man.groupId, action: 'read' });
      allowed = d.allowed;
    }
    if (allowed && isGEAI(callerGaii)) allowed = await ecoMayReadKey(storage, callerGaii, manKey);
    return allowed;
  };

  /** Can this accessor read the workspace's content (i.e. its manifest)? One manifest scan, then the
   *  shared {@link canReadWsManifest} decision. */
  const canReadWs = async (id: string, ws: string, callerGaii: string): Promise<boolean> =>
    canReadWsManifest(callerGaii, `organism.${id}.w.${ws}.meta.manifest`,
      await readWorkspaceMetaRecord(storage, id, ws, 'meta.manifest', config.nodeId));

  /** Batch-fetch the manifest record of MANY workspaces in ONE cross-owner `key IN (…)` read. Returns wsId → the manifest copy that
   *  counts (workspaceMetaReader: the creator's, then a manager's; never the freshest whoever wrote it) —
   *  collapses the discovery list's per-workspace canReadWs manifest scans (N → 1). Pair with
   *  {@link canReadWsManifest} to resolve each workspace's access from the pre-fetched manifest without a
   *  second round-trip. */
  const readWsManifests = async (id: string, wsIds: string[]): Promise<Map<string, MemoryRecord>> => {
    const out = new Map<string, MemoryRecord>();
    if (wsIds.length === 0) return out;
    const reader = workspaceMetaReader(storage, id, config.nodeId);
    const keyOf = (ws: string) => `organism.${id}.w.${ws}.meta.manifest`;
    const recs: MemoryRecord[] = await storage.getMemoryByKeysAnyOwner(wsIds.map(keyOf));
    for (const ws of wsIds) {
      const m = await reader.pick(ws, 'meta.manifest', recs);
      if (m) out.set(ws, m);
    }
    return out;
  };

  /** Distinct workspace-id count per organism, batched: ONE cross-owner key-IN read of every org's
   *  registry record (`organism.{id}.meta.workspaces` — one per member who created a workspace) instead
   *  of a listAllMemory scan per organism on the ?include=counts list view. Returns orgId → count
   *  (0 for an org with no registry). */
  const workspaceCountsByOrg = async (orgIds: string[]): Promise<Map<string, number>> => {
    const counts = new Map<string, number>(orgIds.map(id => [id, 0]));
    if (orgIds.length === 0) return counts;
    const keyToOrg = new Map(orgIds.map(id => [wsRegPrefix(id), id]));
    const idsByOrg = new Map<string, Set<string>>(orgIds.map(id => [id, new Set<string>()]));
    const recs: MemoryRecord[] = await storage.getMemoryByKeysAnyOwner([...keyToOrg.keys()]);
    for (const rec of recs) {
      const orgId = keyToOrg.get(rec.key);   // exact-key match (skips any `…workspaces.*` sibling)
      if (!orgId) continue;
      const set = idsByOrg.get(orgId)!;
      for (const w of registryEntriesOf(rec.value)) set.add(w.id);
    }
    for (const [id, set] of idsByOrg) counts.set(id, set.size);
    return counts;
  };

  /** workspace-id → name map per organism, batched with the SAME ONE cross-owner key-IN registry read as
   *  {@link workspaceCountsByOrg}. Backs the "Waiting for you" aggregate's ws-name lookup (was a registry
   *  scan per organism-with-approvals). Returns orgId → Map(wsId → name); an org with no registry is absent. */
  const workspaceNamesByOrg = async (orgIds: string[]): Promise<Map<string, Map<string, string>>> => {
    const out = new Map<string, Map<string, string>>();
    if (orgIds.length === 0) return out;
    const keyToOrg = new Map(orgIds.map(id => [wsRegPrefix(id), id]));
    const recs: MemoryRecord[] = await storage.getMemoryByKeysAnyOwner([...keyToOrg.keys()]);
    for (const rec of recs) {
      const orgId = keyToOrg.get(rec.key);   // exact-key match
      if (!orgId) continue;
      let names = out.get(orgId);
      if (!names) { names = new Map<string, string>(); out.set(orgId, names); }
      for (const w of registryEntriesOf(rec.value)) if (!names.has(w.id)) names.set(w.id, w.name ?? w.id);
    }
    return out;
  };

  /** Create a consent grant if an equivalent active one doesn't already exist (idempotent). The one
   *  implementation is services/consent/write.ts ensureConsentGranted, which the knowledge shares ask
   *  too: a new grant leaves its row in the trail and its event in the person's feed (coherence C1). */
  const ensureConsent = async (ownerGaii: string, dataPattern: string, recipient: string, purpose: string): Promise<void> => {
    await ensureConsentGranted({ storage, config }, ownerGaii, { ownerGaii, dataPattern, recipient, purpose });
  };

  // Workspace member roles delegate to the ONE shared service (services/place/roles.ts) so the REST
  // routes, the MCP tools, and the invitation-accept path share a single authority path (no parallel
  // ad-hoc mechanism). These thin wrappers keep the route-local call sites terse.
  /** Set a member's role, stamping provenance (source + grantedBy) for the members listing. */
  const setWorkspaceRole = (creatorGhii: string, id: string, ws: string, grantee: string, role: WsRole, source: WsGrantSource, grantedBy: string) =>
    grantWorkspaceRole(storage, config, { creatorGhii, orgId: id, ws, grantee, role, source, grantedBy });
  const revokeWorkspaceRole = (creatorGhii: string, id: string, ws: string, grantee: string) =>
    revokeWsRoleSvc(storage, config, { creatorGhii, orgId: id, ws, grantee });
  /** Map the creator's active grants → each member's current role + provenance for a workspace. */
  const memberRolesForWs = (creatorGhii: string, id: string, ws: string): Promise<Map<string, WsMemberRole>> =>
    listWorkspaceMemberRoles(storage, config, { creatorGhii, orgId: id, ws });

  // ── Document-space public sharing (meta.share) ──

  // The copy that counts (services/workspace/meta.ts), so a member's own copy shares nothing. Read,
  // shown and set in services/workspace/share.ts, which the share MCP tool runs too.
  const readShareMeta = (id: string, ws: string): Promise<ResolvedShare> => readShareMetaOf(storage, config, id, ws);

  /** The share state as the API is allowed to show it — the password hash and the feed key's hash NEVER leave the server. */
  const redactShare = (share: ResolvedShare): Record<string, unknown> => redactShareOf(share);

  /** Gate the NO-AUTH public read path by the share's access mode. Returns null when allowed,
   *  else the 401 error code + message the caller should send. Assumes the caller has already
   *  established that something IS shared (404 no-disclosure runs first). */
  const shareGateDenied = async (
    req: { auth?: VerifiedToken; headers: IncomingHttpHeaders }, organism: { agentGaiis: string[] }, id: string, ws: string, share: ResolvedShare,
  ): Promise<{ code: string; message: string } | null> => {
    if (share.access === 'open') return null;
    // A session signed in on ANOTHER node is a visitor here, not an account of this node: 'account'
    // means this node's accounts and their agents (plan doc-mvcn6c7e4e5q, V0.5).
    const authed = isNodeAccount(req.auth);
    if (share.access === 'account') {
      return authed ? null : { code: 'SHARE_ACCOUNT_REQUIRED', message: 'Sign in to view these shared documents' };
    }
    // The members of this workspace's own organism (plan doc-mvcn6c7e4e5q V3.4), by the rule of the
    // organism audience (services/audience.ts isOrganismMember): a person by their own membership, an
    // agent by its owner's and only when the organism admits the agent. An agent on the organism's
    // agent list whose owner is not an active member is not a member here (security review portion 5,
    // C6, decided 2026-12-14); memberRole still counts it for the organism's own operations.
    if (share.access === 'organism') {
      if (!authed) return { code: 'SHARE_ACCOUNT_REQUIRED', message: 'Sign in to view these shared documents' };
      return await isOrganismMember(storage, id, req.auth) ? null : { code: 'SHARE_MEMBERS_ONLY', message: 'These documents are shared with the members of this organisation only' };
    }
    // access === 'password': a valid share token for THIS org+ws, or an authenticated org member.
    const rawToken = req.headers['x-share-token'];
    const token = typeof rawToken === 'string' ? rawToken : undefined;
    if (token) {
      try {
        const v = await verifyShareToken(token);
        // The token names the password it was unlocked with; after a change it opens nothing.
        if (v.org === id && v.ws === ws && share.passwordHash && v.pwv === shareTokenVersionOf(share.passwordHash)) return null;
      // eslint-disable-next-line aimeat/no-silent-catch -- invalid/expired token falls through to the 401
      } catch { /* invalid/expired token falls through to the 401 */ }
    }
    // A member passes without the password, by the same rule as the 'organism' access above.
    if (authed && await isOrganismMember(storage, id, req.auth)) return null;
    return { code: 'SHARE_PASSWORD_REQUIRED', message: 'This share is password-protected' };
  };

  // The published content a share hands out, and the member read of records (workspace-public-collectors.ts).
  const { isDocPublic, readWsManifestValue, collectPublicDocs, collectWsRecords, collectPublicRecords, docsToMarkdown } = createPublicCollectors(storage, config);

  // Normalize an `agent` body field (full GAII or bare name → full GAII under the given owner).
  const toAgentGaii = (agent: unknown, owner: string): string => {
    const s = String(agent || '').trim();
    return s.includes('#') ? s : `${s}#${owner}@${config.nodeId}`;
  };

  // requireWsManager, requireOrgAdmin, codeInviteGuards, requireOrgMember and archiveHandler take an
  // Express request and response: routes/organisms/shared.ts adds them for the route groups.
  return {
    memberRole, readManifest, writeDecision, readConfig, canWriteNamespace, draftedInstances, draftBinding, reopenRefusal, publishDraft, publishDraftsBatch, revertToDraft,
    wsRegPrefix, bareOwner, findWsEntry, canReadWs, canReadWsManifest, readWsManifests, workspaceCountsByOrg, workspaceNamesByOrg, ensureConsent,
    setWorkspaceRole, revokeWorkspaceRole, memberRolesForWs,
    readShareMeta, redactShare, shareGateDenied, isDocPublic, readWsManifestValue, collectPublicDocs, collectPublicRecords, collectWsRecords, docsToMarkdown,
    toAgentGaii,
    validateArchiveTarget,
  };
}
