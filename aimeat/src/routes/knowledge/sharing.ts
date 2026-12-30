/**
 * @file src/routes/knowledge/sharing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Knowledge package sharing routes — update sharing settings, per-entry visibility,
 *   clone public entries, and export as portable JSON. Extracted from src/routes/knowledge.ts to
 *   satisfy max-file-lines.
 * @version-history
 *   2026-12-30 — A clone and an export look the chosen entries up in a set (security review portion 98).
 *   2026-12-30 — A clone and an export read the manifest's lines through manifestLines, so a manifest of an
 *     older node without a list is answered and not a 500 (security review portion 98, V1-14).
 *   2026-12-27 — The clone answers a package kept from the public as a missing one (consumer accounts phase 5).
 *   2026-12-26 — An entry is not bound to a sharing group the package's owner neither owns nor is in.
 *   2026-12-26 — A query parameter given twice answers 400 with its name (security review, decision U3-9).
 *   2026-12-23 — The clone's manifest and entries carry what their sources say about AI
 *     (services/ai/provenance-copy.ts; security review portion 38, coherence C3).
 *   2026-12-14 — PATCH /v1/knowledge/:id/sharing and PATCH /v1/knowledge/:id/entries/:entryKey/visibility
 *     hold the manifest and the entry record to their labels' audience caps (409 LABEL_CAPS_AUDIENCE,
 *     publish-decisions/cap-recheck.ts knowledgeCapRefusal), as PUT /v1/memory holds the same records;
 *     they made either public past its cap (coherence review C1).
 *   2026-12-13 — The clone takes the first copy of the package's key of any visibility, and only when it
 *     is public, so another account's younger public record at a private package's key is not cloned as
 *     the package; the export reads through readablePackageCopy (decisions 1 and 2 of 2026-12-13).
 *   2026-12-13 — The clone finds a public package in every namespace a package is stored in, so one a
 *     person imported in person can be cloned (C3); it copies a record a line names only when the
 *     record's own read rule admits the cloner, as the export reads it (F-26de6ea364); the clone and the
 *     export read a line's short key under the package, not the root record of that name (C9) (security
 *     review 2026-12-13).
 *   2026-12-13 — PATCH /v1/knowledge/:id/sharing refuses an audience wider than the operator's standing
 *     delist or restrict of the package allows, 403 OPERATOR_REVIEW_LIMIT with the review's reason, before
 *     anything is written or a publish request is filed; a change within the review is unchanged
 *     (security review 2026-12-13, F-13edda7f8b).
 *   v1.9.1 — 2026-12-06 — The export download is named through attachmentDisposition.
 *   v1.9.0 — 2026-11-28 — The export reads each record a line names on the ordinary read rule
 *     (services/memory/record-read.ts), keeping the organism members' read of an entry of this package
 *     whose line names their organism (F7). The clone writes the manifest and the copies through
 *     writeMemoryRecord after one measure of the ceilings, asks the publish gate once (an agent it asks
 *     about stores the copies private and gets 202 with `publish_request`) and the closed node, and
 *     refuses a clone with nothing to copy, 400 NOTHING_TO_CLONE (F8). The sharing and entry PATCH write
 *     the manifest as their caller through the shared writer and answer its refusal. No exported or
 *     cloned line carries an inline `value` (F4) (secaudit2026nov26).
 *   2026-11-05 — The entry visibility PATCH refuses 'group' with no group_id on a record that has no
 *     group, and a group_id naming no group, with 400 INVALID_INPUT (storage/memory-sharing.ts).
 *   2026-10-31 — The sharing PATCH reads catalog_listed as the boolean setKnowledgeSharing stores, so a
 *     truthy non-boolean (1, "yes") asks the publish gate and is lowered on a closed node as true is
 *     (secaudit 2026-10-31 inv-09).
 *   2026-10-27 — The clone copies the source copy the package's importer wrote (firstPackageCopy)
 *     (secaudit2026oct26).
 *   2026-10-24 — The sharing PATCH, the entry visibility PATCH and the clone refuse the shared
 *     anonymous principal with refuseAnonymousPrincipal: a package lives under packages/<id>/, outside
 *     the anonymous.* namespace (secaudit2026oct22, routes/auth.ts:anonymous-mint:writes-outside-anonymous-namespace).
 *   v1.8.0 — 2026-10-22 — The clone's derived-from link is a row of the cloner's namespace, and its
 *     linked_by is the cloner's full identity rather than the bare account name (secaudit 2026-10, v78
 *     and v79).
 *   v1.7.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, the sharing PATCH
 *     asked to list the package stores the audience 'members' (unlisted) and the entry PATCH asked
 *     public stores 'members', each with the warning PUBLIC_IS_SIGNED_IN_HERE, before the publish
 *     gate (services/closed-node-level.ts, plan V1.6).
 *   v1.6.0 — 2026-10-18 — PATCH /v1/knowledge/:id/sharing (to audience public / catalog_listed) and the
 *     entry PATCH (to public) ask the publish gate: an agent without publish:public keeps the package's
 *     audience or the entry's visibility and gets 202 with `publish_request`. The two writes moved to
 *     services/knowledge-sharing.ts, which the approved request calls (plan doc-mvcn6c7e4e5q, V4).
 *   v1.5.0 — 2026-10-17 — PATCH /v1/knowledge/:id/sharing takes `audience` (owner, members,
 *     organism:<id>, public; public is catalog_listed) and the entry PATCH takes members and
 *     organism:<id>; an organism the writer is not in is 400 NOT_ORGANISM_MEMBER before anything is
 *     written. The export finds its manifest by findReadableManifest, so a members or organism
 *     package exports to whom services/audience.ts admits, with the entries it admits (plan V3.6).
 *   v1.4.0 — 2026-10-16 — The export carries `entry_provenance`: each exported entry's provenance block,
 *     keyed like `entry_data`, so the public knowledge viewer labels an entry an AI wrote.
 *   v1.3.0 — 2026-10-13 — The pacing amount is sharing.toll_morsels: the PATCH write-back, the clone
 *     and the export use the new name, and a manifest stored with sharing.morsel_price is answered
 *     under it (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.1.0 — 2026-10-12 — requireRestScope (auth/rest-scope-gate.ts): memory:write on PATCH /v1/knowledge/:id/sharing, PATCH /v1/knowledge/:id/entries/:entryKey/visibility. Allowed with the Deprecation headers before 4.0.0, refused from it (wish-rest-reitit-ilman-scope-tarkistusta-agentti-p-see-kaikkeen).
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/knowledge.ts (max-file-lines)
 *   v1.1.0 — 2026-07-16 — clone + export manifest lookups batch the per-identity scan (listMemoryForOwners)
 *   v1.2.0 — 2026-09-29 — TARGET-082 V4: clone and export pass the source manifest and entries
 *     through the requester's classification reader (readerFor). Clone copies only what the
 *     requester may see (show); export hands out only what the requester may see and what may leave
 *     (show, then leave with kind 'export'). A manifest the requester may not see answers 404; one
 *     that may not leave answers 403 CLASSIFIED. An entry held back is left out of `entry_data` and
 *     of the package's entry list alike.
 *   v1.2.1 — 2026-09-29 — The export's CLASSIFIED refusal is refuseClassified(): a plain sentence and
 *     the way forward, the package id and label in details.
 */
import type { Router, Request } from 'express';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, KnowledgeManifest, MemoryRecord } from '../../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { refuseAnonymousPrincipal, isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { success, error } from '../../middleware/envelope.js';
import { singleQuery } from '../../middleware/single-query.js';
import { attachmentDisposition } from '../../utils/file-download-headers.js';
import { refuseClassified } from '../../middleware/refusals.js';
import { emitChange } from '../../services/event-bus.js';
import type { KnowledgeHelpers } from './helpers.js';
import { manifestLines } from '../../services/knowledge-record/manifest-read.js';
import { findPackageCopy, packageWithheld } from '../../services/knowledge-record/package-copy.js';
import { presentKnowledgeManifest } from '../../services/morsel/toll-morsels-names.js';
import { readerFor } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { requireRestScope } from '../../auth/rest-scope-gate.js';
import { loadServedProvenanceMany, provenanceItemBlock } from '../../services/ai/provenance-marks.js';
import { provenanceForCopy } from '../../services/ai/provenance-copy.js';
import { memoryContentBytes } from '../../utils/memory-content.js';
import { localAccountName, isForeignPrincipal } from '../../utils/gaii.js';
import { readStoredRecord } from '../../services/memory/record-read.js';
import { KNOWLEDGE_CONTENT_TYPES } from '../../schemas/knowledge-package.js';
import { presentMemory } from '../../services/classification/present-memory.js';
import { writePackageRecords } from '../../services/knowledge/package-write.js';
import { checkAudienceWrite } from '../../services/publishing/audience-write.js';
import {
  KNOWLEDGE_PACKAGE_LEVELS, KNOWLEDGE_PACKAGE_SPELLING, KNOWLEDGE_ENTRY_LEVELS,
  packageAudienceOf, entryRecordVisibility, knowledgeAudienceAllows,
} from '../../services/knowledge-record/audience.js';
import { setKnowledgeSharing, setKnowledgeEntryVisibility, findKnowledgeEntry, knowledgeEntryKey } from '../../services/knowledge/sharing.js';
import { memoryGroupRefusal, unknownGroupRefusal } from '../../storage/memory-sharing.js';
import { groupKnownTo } from '../../services/sharing-groups/reach.js';
import { knowledgePublishAsk, fileKnowledgeAsk } from '../../services/knowledge/publish-ask.js';
import { closedNodeLevel, closedNodeWarnings } from '../../services/closed-node-level.js';
import { isRaiseToPublic } from '../../services/publishing/publish-gate.js';
import { callerOf } from '../../middleware/caller.js';
import { reviewLimitRefusal } from '../../services/knowledge-record/review-reach.js';
import { knowledgeCapRefusal } from '../../services/publish-decisions/cap-recheck.js';

/** The classification address of a package record (manifest or entry). */
const targetOfRecord = (r: MemoryRecord) => memoryTarget(r.ownerGaii, r.key);

/** The organism a package was contributed to, from the manifest's `organism:<id>` tag, else null. */
function organismOfManifest(manifest: MemoryRecord): string | null {
  const tag = (manifest.tags ?? []).find(t => t.startsWith('organism:'));
  return tag ? tag.slice('organism:'.length) || null : null;
}

export function registerSharingRoutes(
  router: Router,
  config: AimeatConfig,
  storage: Storage,
  helpers: KnowledgeHelpers,
): void {
  const { resolve, findOwnerScopeMemory, findReadableManifest } = helpers;
  /** Who raises a record, as the label cap names them: an agent or an ecosystem app is an AI (memory-gate/publish-gate.ts). */
  const capBy = (req: Request) => {
    const caller = callerOf(req, config.nodeId, storage);
    return { principal: caller.principal, kind: caller.kind === 'agent' || caller.kind === 'ecosystem' ? 'ai' as const : 'human' as const };
  };
  /** The caller as the shared memory writer takes it, for the manifest writes (services/knowledge/sharing.ts). */
  const writerOf = (req: Request) => ({
    ...callerOf(req, config.nodeId, storage).principalView, federated: isForeignPrincipal(req.auth),
    ...(req.auth?.app ? { app: req.auth.app } : {}),
  });

  /* ── PATCH /v1/knowledge/:id/sharing — Update package sharing settings ── */
  router.patch('/v1/knowledge/:id/sharing', requireAuth(), refuseAnonymousPrincipal(), requireRestScope('memory:write'), requireRole('agent'), async (req, res) => {
    const packageId = req.params.id as string;
    const { catalog_listed: listedSent, allow_clone, audience } = req.body ?? {};
    // catalog_listed as setKnowledgeSharing stores it (!!), so the publish gate and the closed node's
    // lowering below decide on the value that is written (secaudit 2026-10-31 inv-09).
    const catalog_listed = listedSent === undefined ? undefined : !!listedSent;

    const manifestKey = `packages/${packageId}/manifest`;
    const found = await findOwnerScopeMemory(req, manifestKey);
    if (!found) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }
    const { record: existing, ownerGaii } = found;

    // The audience, checked before anything is written (services/publishing/audience-write.ts): an organism the
    // writer is not in is 400 NOT_ORGANISM_MEMBER. `public` is the catalogue, so it and
    // catalog_listed must not disagree.
    if (audience !== undefined) {
      const checked = await checkAudienceWrite(storage, audience, req.auth, KNOWLEDGE_PACKAGE_LEVELS, KNOWLEDGE_PACKAGE_SPELLING);
      if (!checked.ok) { res.status(checked.status).json(error(config.nodeId, checked.code, checked.message)); return; }
      if (catalog_listed !== undefined && !!catalog_listed !== (audience === 'public')) {
        res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'catalog_listed is true exactly when the audience is public; send one of the two.'));
        return;
      }
    }

    // Listing the package (audience public) asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
    // On an ask the package keeps its audience, the rest of the change is written, and the request
    // is filed after the write.
    const before = typeof existing.value === 'string' ? JSON.parse(existing.value as string) : existing.value;
    const audienceNow = packageAudienceOf(before);
    const wantsPublic = audience === 'public' || (audience === undefined && catalog_listed === true);
    // A closed node keeps the package unlisted at the audience 'members' and says so (plan V1.6),
    // before the gate, so the lowered change asks nothing.
    const closed = closedNodeLevel(config, wantsPublic ? 'public' : undefined, 'members' as const, { from: audienceNow });
    // An operator's delist or restrict of this package holds: an audience wider than the review allows
    // is refused with the review's reason before anything is written or a publish request is filed. The
    // shared memory writer asks the same of every manifest write (services/knowledge-record/review-reach.ts;
    // security review 2026-12-13, F-13edda7f8b).
    const audienceAfter = closed.warning ? closed.level : (audience ?? (catalog_listed === true ? 'public' : undefined));
    const limited = audienceAfter ? await reviewLimitRefusal(storage, manifestKey, audienceAfter, localAccountName(ownerGaii)) : null;
    if (limited) { res.status(limited.status).json(error(config.nodeId, limited.code, limited.message)); return; }
    // The manifest is a memory record with a label: an audience past its label's cap is refused as
    // PUT /v1/memory refuses it, before the publish gate (coherence review C1, 2026-12-14).
    const capped = audienceAfter ? await knowledgeCapRefusal({ storage, config }, capBy(req), ownerGaii,
      [{ key: manifestKey, from: existing.visibility, to: audienceAfter }], `PATCH /v1/knowledge/${packageId}/sharing`) : null;
    if (capped) { res.status(capped.status).json(error(config.nodeId, capped.code, capped.message)); return; }
    const ask = knowledgePublishAsk({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app,
      wantsPublic && audienceNow !== 'public' && !closed.warning);
    if (ask.kind === 'refused') {
      res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
      return;
    }

    // The write: services/knowledge/sharing.ts, which an approved publish request calls too. The
    // manifest goes through the shared memory writer as this caller; its refusal is the answer.
    const { manifest, refused } = await setKnowledgeSharing({ storage, config, writer: writerOf(req) }, found, packageId,
      ask.kind === 'ask' ? { allow_clone }
        : closed.warning ? { audience: closed.level, allow_clone }
          : { audience, catalog_listed, allow_clone });
    if (refused) { res.status(refused.status).json(error(config.nodeId, refused.code, refused.message)); return; }
    const asked = ask.kind === 'ask'
      ? await fileKnowledgeAsk({ storage, config }, req.auth!.owner, ask.requester, {
        ownerGaii, packageId, name: String(manifest.name ?? packageId), field: 'audience', from: audienceNow, entries: [],
      })
      : closedNodeWarnings(closed.warning);

    res.status(asked.publish_request ? 202 : 200).json(success(config.nodeId, {
      package_id: packageId,
      sharing: manifest.sharing,
      audience: packageAudienceOf(manifest),
      ...asked,
    }));
  });

  /* ── PATCH /v1/knowledge/:id/entries/:entryKey/visibility — Change entry visibility ── */
  router.patch('/v1/knowledge/:id/entries/:entryKey/visibility', requireAuth(), refuseAnonymousPrincipal(), requireRestScope('memory:write'), requireRole('agent'), async (req, res) => {
    const packageId = req.params.id as string;
    const entryKey = req.params.entryKey as string;
    const { visibility, group_id: groupId } = req.body ?? {};

    const between = typeof visibility === 'string' && (visibility === 'members' || visibility.startsWith('organism:'));
    if (!between && !['private', 'owner', 'group', 'public'].includes(visibility)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'Visibility must be private, owner, group, members, organism:<id>, or public'));
      return;
    }

    const manifestKey = `packages/${packageId}/manifest`;
    const found = await findOwnerScopeMemory(req, manifestKey);
    if (!found) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found'));
      return;
    }
    const { record: existing, ownerGaii } = found;

    // members and organism:<id> are audience.ts levels; an organism the writer is not in is refused
    // before anything is written (services/publishing/audience-write.ts).
    if (between) {
      const checked = await checkAudienceWrite(storage, visibility, req.auth, KNOWLEDGE_ENTRY_LEVELS);
      if (!checked.ok) { res.status(checked.status).json(error(config.nodeId, checked.code, checked.message)); return; }
    }

    const manifest: KnowledgeManifest = typeof existing.value === 'string'
      ? JSON.parse(existing.value as string)
      : { ...(existing.value as KnowledgeManifest) };
    const entry = findKnowledgeEntry(manifest, entryKey);
    if (!entry) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Entry not found in package'));
      return;
    }

    // An entry at 'group' names its group, or its record has one (storage/memory-sharing.ts).
    if (visibility === 'group') {
      const stored = await storage.getMemoryMeta(ownerGaii, knowledgeEntryKey(packageId, entry.key));
      const noGroup = memoryGroupRefusal('group', groupId, stored) ?? await unknownGroupRefusal(storage, 'group', groupId, groupKnownTo(ownerGaii), stored?.groupId);
      if (noGroup) { res.status(noGroup.status).json(error(config.nodeId, noGroup.code, noGroup.message)); return; }
    }

    // A closed node keeps the entry at 'members' and says so (plan V1.6), before the gate.
    const closed = closedNodeLevel(config, visibility as string, 'members' as const, { from: entry.visibility });
    // The entry's own record is a memory record with a label: a level past its label's cap is refused
    // as PUT /v1/memory refuses it, before the publish gate (coherence review C1, 2026-12-14).
    const entryRecordKey = knowledgeEntryKey(packageId, entry.key);
    const entryNow = await storage.getMemoryMeta(ownerGaii, entryRecordKey);
    const capped = await knowledgeCapRefusal({ storage, config }, capBy(req), ownerGaii,
      [{ key: entryRecordKey, from: entryNow?.visibility ?? entry.visibility, to: closed.level }], `PATCH /v1/knowledge/${packageId}/entries/${entryKey}/visibility`);
    if (capped) { res.status(capped.status).json(error(config.nodeId, capped.code, capped.message)); return; }
    // Making the entry public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4). On an ask
    // nothing is written (the visibility was the whole change) and the request is filed.
    const ask = knowledgePublishAsk({ storage, config }, callerOf(req, config.nodeId, storage), req.auth?.app,
      isRaiseToPublic(entry.visibility, closed.level));
    if (ask.kind === 'refused') {
      res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
      return;
    }
    if (ask.kind === 'ask') {
      const from = String(entry.visibility ?? 'private');
      const asked = await fileKnowledgeAsk({ storage, config }, req.auth!.owner, ask.requester, {
        ownerGaii, packageId, name: String(manifest.name ?? packageId), field: 'entries', from, entries: [entry.key],
      });
      res.status(asked.publish_request ? 202 : 200).json(success(config.nodeId, {
        package_id: packageId, entry_key: entryKey, visibility: from, ...asked,
      }));
      return;
    }

    // The write: services/knowledge/sharing.ts, which an approved publish request calls too.
    const done = await setKnowledgeEntryVisibility({ storage, config, writer: writerOf(req) }, found, packageId, entryKey, closed.level, groupId);
    if (typeof done === 'object') { res.status(done.status).json(error(config.nodeId, done.code, done.message)); return; }
    res.json(success(config.nodeId, {
      package_id: packageId,
      entry_key: entryKey,
      visibility: closed.level,
      ...closedNodeWarnings(closed.warning),
    }));
  });

  /* ── POST /v1/knowledge/:id/clone — Clone public entries to your own namespace ── */
  router.post('/v1/knowledge/:id/clone', requireAuth(), refuseAnonymousPrincipal(), requireScope('memory:write'), async (req, res) => {
    const requesterGaii = resolve(req);
    const requesterGhii = req.auth!.owner as string;
    const sourcePackageId = req.params.id as string;
    const { entries: requestedEntries } = req.body;

    const sourceManifestKey = `packages/${sourcePackageId}/manifest`;

    // The source manifest: the first public copy at the key, in every namespace a package of this node
    // is stored in (services/knowledge-record/package-copy.ts), so a package a person imported in person is
    // cloned as one an agent imported is. The clone read the agents' namespaces only (C3, security
    // review 2026-12-13).
    // The first copy of any visibility names the package, and the clone takes it only when it is public:
    // another account's younger public record at a private package's key is not the package (decision 2
    // of 2026-12-13, services/knowledge-record/package-copy.ts).
    const first = await findPackageCopy(storage, config.nodeId, sourceManifestKey);
    const found: MemoryRecord | null = first?.visibility === 'public' && !packageWithheld(first) ? first : null;
    // A clone copies another owner's content to the requester: only what the requester may see is
    // copied (the classification reader, TARGET-082). A hidden manifest answers like a missing one.
    const reader = readerFor({ storage, config }, req.auth);
    const [sourceManifest] = found ? await reader.show([found], targetOfRecord) : [];
    const sourceOwnerGaii = sourceManifest?.ownerGaii ?? '';

    if (!sourceManifest || !sourceManifest.value) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Source package not found or not public'));
      return;
    }

    const manifest = sourceManifest.value as KnowledgeManifest;

    if (!manifest.sharing?.allow_clone) {
      res.status(403).json(error(config.nodeId, 'CLONE_DISABLED', 'This package does not allow cloning'));
      return;
    }

    // Clone requested entries (only public ones)
    const publicEntries = manifestLines(manifest).filter(e => e.visibility === 'public');
    const wanted = Array.isArray(requestedEntries) ? new Set<unknown>(requestedEntries) : null;
    const requested = wanted
      ? publicEntries.filter(e => wanted.has(e.key.split('/').pop()))
      : publicEntries;

    const now = new Date().toISOString();
    const newPackageId = randomUUID();

    // Each record a line names is read on the ordinary read rule, as the export of the same package
    // reads it (services/memory/record-read.ts: the stored visibility, the access guard, then what the
    // classification reader shows). The line's word "public" alone copied any record of the source
    // namespace the line named, a private one too (F-26de6ea364). A short key names the record under
    // the package (knowledgeEntryKey), as every other reader of a line places it (C9; security review
    // 2026-12-13). One the requester may not read is not copied and is left out of the cloned
    // manifest's entry list too.
    const cloner = {
      auth: req.auth, accessorGaii: requesterGaii,
      hasReadWord: () => callerOf(req, config.nodeId, storage).has('memory:read'),
    };
    const readable: Array<{ entry: (typeof requested)[number]; record: MemoryRecord }> = [];
    for (const entry of requested) {
      const record = await storage.getMemory(sourceOwnerGaii, knowledgeEntryKey(sourcePackageId, entry.key));
      if (!record) continue;
      const decided = await readStoredRecord({ storage, config }, cloner, record);
      if (decided.ok) readable.push({ entry, record: decided.record });
    }
    if (readable.length === 0) {
      res.status(400).json(error(config.nodeId, 'NOTHING_TO_CLONE', 'This package has no public entry you may copy, so a clone would be empty. Nothing was saved.'));
      return;
    }

    // The copies are public records in the requester's namespace, so they ask what any write that
    // makes a record public asks (secaudit2026nov26 F8): a node that shows its content to signed-in
    // accounts only stores them at 'members' and says so, and an agent the publish gate asks about
    // stores them private and files one request naming them. A person cloning in person loses nothing.
    const copyLevel = (e: (typeof requested)[number]) => entryRecordVisibility(e.visibility);
    const wantsPublic = readable.some(r => copyLevel(r.entry) === 'public');
    const closed = closedNodeLevel(config, wantsPublic ? 'public' : undefined, 'members' as const);
    const who = callerOf(req, config.nodeId, storage);
    const ask = knowledgePublishAsk({ storage, config }, who, req.auth?.app, wantsPublic && !closed.warning);
    if (ask.kind === 'refused') {
      res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
      return;
    }
    const levelOf = (e: (typeof requested)[number]): MemoryRecord['visibility'] => {
      const level = copyLevel(e);
      if (level !== 'public') return level;
      return ask.kind === 'ask' ? 'private' : closed.warning ? 'members' : level;
    };
    const copies = readable.map(({ entry, record }) => ({
      entry, record, key: `packages/${newPackageId}/${entry.key.split('/').pop() ?? entry.key}`, visibility: levelOf(entry),
    }));

    // Create cloned manifest. Its lines carry no entry content (the schema refuses a `value` on a line,
    // secaudit2026nov26 F4). The clone is a new package, so its manifest passes the manifest schema
    // (services/knowledge-record/manifest-write.ts); a package an older node stored without what a new
    // manifest needs gets the import's defaults, so it can still be cloned.
    const known = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
    const { maturity: sourceMaturity, ...sourceRest } = manifest;
    const clonedManifest = {
      ...sourceRest,
      ...(known(['draft', 'review', 'published'], sourceMaturity) ? { maturity: sourceMaturity } : {}),
      type: 'knowledge-package',
      name: typeof manifest.name === 'string' && manifest.name ? manifest.name.slice(0, 200) : sourcePackageId,
      content_type: (known(KNOWLEDGE_CONTENT_TYPES, manifest.content_type) ? manifest.content_type : 'collection') as KnowledgeManifest['content_type'],
      language: typeof manifest.language === 'string' && manifest.language.length >= 2 && manifest.language.length <= 5 ? manifest.language : 'en',
      version: '1.0.0',
      author: requesterGhii,
      tags: Array.isArray(manifest.tags) ? manifest.tags.filter(t => typeof t === 'string').slice(0, 30) : [],
      synthesis: manifest.synthesis ?? { level: 'original', description: `Cloned from ${manifest.name}` },
      created: now,
      updated: now,
      entries: copies.map(({ entry, key, visibility }) => {
        const line: typeof entry & { value?: unknown } = { ...entry, key, visibility: visibility as typeof entry.visibility };
        delete line.value;
        return line;
      }),
      links: [{
        target: sourceManifestKey,
        relation: 'derived-from' as const,
        description: `Cloned from ${manifest.name} by ${manifest.author}`,
        linked_at: now,
      }],
      sharing: {
        catalog_listed: false,
        allow_clone: !!manifest.sharing.allow_clone,
        ...(typeof manifest.sharing.license === 'string' ? { license: manifest.sharing.license } : {}),
        toll_morsels: 0,
      },
    } as KnowledgeManifest;

    // What each copy says about AI is what its source says (services/ai/provenance-copy.ts): the reader of
    // the clone sees the label the reader of the source saw, and the cloner is not named as the writer.
    const copied = async (source: MemoryRecord, value: unknown, unchanged: boolean, visibility: MemoryRecord['visibility']) => ({
      provenanceOfCopy: {
        id: await provenanceForCopy(storage, config, {
          sourceId: source.aiProvenanceId, principal: requesterGaii, content: memoryContentBytes(value), unchanged,
          pipeline: 'rest.knowledge_clone', visibility,
        }),
      },
    });
    const entryRecords = [];
    for (const c of copies) {
      entryRecords.push({
        key: c.key, value: c.record.value, visibility: c.visibility, tags: [...c.record.tags, 'cloned'],
        ...await copied(c.record, c.record.value, true, c.visibility),
      });
    }

    // The manifest and the copies through the shared memory writer, after one measure of the memory
    // ceilings over all of them (services/knowledge/package-write.ts): the clone wrote with
    // storage.setMemory, past the ceilings, the byte budget and the publish gate.
    const written = await writePackageRecords({ storage, config }, {
      ...who.principalView, targetGaii: requesterGaii, federated: isForeignPrincipal(req.auth), ...(req.auth?.app ? { app: req.auth.app } : {}),
    }, [
      { key: `packages/${newPackageId}/manifest`, value: clonedManifest, visibility: 'owner', tags: ['knowledge-package', clonedManifest.content_type, ...clonedManifest.tags, 'cloned'], ...await copied(found!, clonedManifest, false, 'owner') },
      ...entryRecords,
    ], 'rest.knowledge_clone');
    if (!written.ok) {
      res.status(written.status).json(error(config.nodeId, written.code, written.message, undefined, written.details));
      return;
    }
    const clonedEntries = copies.map(c => c.key);

    // Create derived-from link: a row of the cloner's namespace, which holds the cloned manifest, by the
    // cloner's account in its full identity (secaudit 2026-10, v78 and v79). The manifest's author
    // field above keeps requesterGhii as it was.
    await storage.createLink({
      source: `packages/${newPackageId}/manifest`,
      target: sourceManifestKey,
      relation: 'derived-from',
      description: `Cloned from ${manifest.name}`,
      linked_at: now,
      linked_by: callerOf(req, config.nodeId, storage).ownerGhii,
    }, requesterGaii);

    // The request the publish gate asked for, now that the copies it names exist.
    const asked = ask.kind === 'ask'
      ? await fileKnowledgeAsk({ storage, config }, req.auth!.owner, ask.requester, {
        ownerGaii: requesterGaii, packageId: newPackageId, name: String(clonedManifest.name ?? newPackageId),
        field: 'entries', from: 'private', entries: copies.filter(c => copyLevel(c.entry) === 'public').map(c => c.key),
      })
      : closedNodeWarnings(closed.warning);

    res.status(asked.publish_request ? 202 : 201).json(success(config.nodeId, {
      cloned_package_id: newPackageId,
      entries_cloned: clonedEntries.length,
      source_package_id: sourcePackageId,
      ...asked,
    }, [
      { description: 'View cloned package', method: 'GET', url: `/v1/knowledge/${newPackageId}` },
    ]));
    emitChange('knowledge');
  });

  /* ── GET /v1/knowledge/:id/export — Export package as portable JSON ── */
  router.get('/v1/knowledge/:id/export', singleQuery(config.nodeId, 'entries'), async (req, res) => {
    const packageId = req.params.id as string;
    const manifestKey = `packages/${packageId}/manifest`;
    const requestedEntries = req.query.entries
      ? (req.query.entries as string).split(',').map(e => e.trim())
      : null;

    // The manifest this caller may read, on the rule GET /v1/knowledge/:id reads it by (helpers.ts
    // findReadableManifest): a public one, the caller's own, or one whose audience (members,
    // organism:<id>) admits the caller. It has passed the classification reader's show already.
    const readable = await findReadableManifest(req, manifestKey);
    const sourceManifest: MemoryRecord | undefined = readable?.record;
    const own = readable?.own ?? false;

    // An export takes content out: what the requester may see, then what may leave (the
    // classification reader's show and leave, TARGET-082). A hidden manifest answers like a missing one.
    const reader = readerFor({ storage, config }, req.auth);
    if (!sourceManifest) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Package not found or not public'));
      return;
    }
    const where = { kind: 'export' as const, organismId: organismOfManifest(sourceManifest) };
    const manifestLeft = (await reader.leave([sourceManifest], targetOfRecord, where)).left[0];
    if (manifestLeft) {
      res.status(403).json(refuseClassified(config, {
        thing: 'package', done: 'exported',
        details: { package_id: packageId, label: manifestLeft.label, reason: manifestLeft.reason },
      }));
      return;
    }
    const sourceOwnerGaii = sourceManifest.ownerGaii;

    const manifest = sourceManifest.value as KnowledgeManifest;
    const nodeUrl = config.baseUrl || `http://localhost:${config.port}`;

    // Collect the entries this caller may read: the public ones, and those whose audience (members,
    // organism:<id>) admits the caller; the package's author reads both of those always.
    const entryData: Record<string, unknown> = {};
    const authorName = localAccountName(sourceOwnerGaii);
    const publicEntries: typeof manifest.entries = [];
    for (const e of manifestLines(manifest)) {
      if (typeof e.visibility !== 'string') continue; // a line that names no audience is for nobody but its owner
      const between = e.visibility === 'members' || e.visibility.startsWith('organism:');
      if (e.visibility === 'public' || (between && (own || await knowledgeAudienceAllows(storage, e.visibility, req.auth, authorName)))) {
        publicEntries.push(e);
      }
    }
    const wanted = requestedEntries ? new Set(requestedEntries) : null;
    const requested = wanted
      ? publicEntries.filter(e => wanted.has(e.key.split('/').pop() ?? ''))
      : publicEntries;

    // Each record a line names is read on the ordinary read rule, the one GET /v1/memory/:gaii/:key
    // asks (services/memory/record-read.ts: its stored visibility, the access guard, then what the
    // classification reader shows). The line's word alone handed out any record of the manifest
    // owner's namespace, so an agent that wrote a public manifest in its owner's namespace naming a
    // private key exported it, to anybody (secaudit2026nov26 F7). One admission stays: an entry of
    // this package (under packages/<id>/) whose line names an organism is stored at 'owner'
    // (entryRecordVisibility), and the organism's members, admitted by the line filter above, read it.
    const entryPrefix = `packages/${packageId}/`;
    const signedIn = !!req.auth && !isAnonymousPrincipal(req.auth);
    const recordReader = {
      auth: req.auth, accessorGaii: signedIn ? resolve(req) : 'anonymous',
      hasReadWord: () => signedIn && callerOf(req, config.nodeId, storage).has('memory:read'),
    };
    const shown: Array<{ entry: (typeof requested)[number]; record: MemoryRecord }> = [];
    const stored: Array<{ entry: (typeof requested)[number] }> = [];
    for (const entry of requested) {
      // A short key names the record under the package, as every other reader of a line places it
      // (knowledgeEntryKey; C9, security review 2026-12-13). It read the root record of that name.
      const entryKey = knowledgeEntryKey(packageId, entry.key);
      const mem = await storage.getMemory(sourceOwnerGaii, entryKey);
      if (!mem) continue;
      stored.push({ entry });
      const organismLine = entry.visibility.startsWith('organism:') && entryKey.startsWith(entryPrefix) && mem.visibility === 'owner';
      if (organismLine) {
        const record = await presentMemory(reader, mem);
        if (record) shown.push({ entry, record });
        continue;
      }
      const decided = await readStoredRecord({ storage, config }, recordReader, mem);
      if (decided.ok) shown.push({ entry, record: decided.record });
    }
    // Then what may leave (the classification reader's leave, kind 'export'); one held back is left out
    // of `entry_data` and of the exported entry list alike.
    const pairTarget = (s: { record: MemoryRecord }) => targetOfRecord(s.record);
    const exported = (await reader.leave(shown, pairTarget, where)).kept;
    const heldBack = new Set(stored.filter(s => !exported.some(x => x.entry === s.entry)).map(s => s.entry.key));
    const entriesToExport = requested.filter(e => !heldBack.has(e.key));

    for (const { entry, record } of exported) {
      const entryName = entry.key.split('/').pop() ?? entry.key;
      entryData[entryName] = record.value;
    }
    // Each entry's own provenance, keyed like `entry_data`: an entry an AI wrote is labelled where
    // it is shown (the public knowledge viewer), and an importer keeps how it was made.
    const entryRecords = await loadServedProvenanceMany(storage, config, exported.map(x => x.record.aiProvenanceId));
    const entryProvenance: Record<string, unknown> = {};
    for (const { entry, record } of exported) {
      const block = provenanceItemBlock(record.aiProvenanceId ? entryRecords.get(record.aiProvenanceId) : undefined);
      if ('ai_provenance' in block) entryProvenance[entry.key.split('/').pop() ?? entry.key] = block.ai_provenance;
    }

    const exportData = {
      aimeat_knowledge_package: true,
      exported_from: {
        node_url: nodeUrl,
        node_id: config.nodeId,
        package_id: packageId,
        author_ghii: manifest.author,
        api_spec: `${nodeUrl}/v1/openapi.yaml`,
        auth_endpoint: `${nodeUrl}/v1/auth/token`,
      },
      package: {
        // A manifest stored before 4.0.0 is exported with sharing.toll_morsels, not morsel_price.
        ...presentKnowledgeManifest(manifest),
        // The lines without an inline `value` an older import left on them (F4).
        entries: presentKnowledgeManifest({ entries: entriesToExport }).entries,
      },
      entry_data: entryData,
      ...(Object.keys(entryProvenance).length ? { entry_provenance: entryProvenance } : {}),
      trust_advisory: 'This knowledge was shared by another user. Verify critical information independently before relying on it.',
    };

    const safeName = manifest.name.replace(/[^a-z0-9]/gi, '-');
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', attachmentDisposition(`${safeName}.json`));
    res.json(exportData);
  });
}
