/**
 * @file src/routes/memory/copy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/memory/copy: copy a public memory record of another identity into the
 *   caller's own memory. Extracted from src/routes/memory/bulk.ts (max-file-lines); the route's history
 *   up to 2026-10-17 is in that file's header.
 * @structure registerCopyRoute(router, ctx)
 * @usage registerCopyRoute(router, ctx)   // from registerBulkRoutes, at the position the route had
 * @version-history
 *   2027-01-02 — A visibility that is not one of the levels is refused, 400 INVALID_INPUT, as the other writers refuse it.
 *   2027-01-02 — A copy at `workspace` lands on a record that has a workspace, and keeps it (Core DATA-06).
 *   2026-12-30 — A copy a write guard refused names no schema address (it read `undefined`).
 *   2026-12-29 — A stored package manifest with the old pacing name is copied (node 5.0.0).
 *   2026-12-27 — A copy never writes a package's record list for an agent (security review portion 73).
 *   2026-12-26 — A copy onto a company's public facts asks company:write (F-625e24d7b2).
 *   2026-12-27 — The quota of a copy is asked with the config: it can be the whole account's (consumer accounts phase 5).
 *   2026-12-27 — A record the node withholds is not copied (services/known/withheld.ts; consumer accounts phase 5).
 *   2026-12-26 — The room of a copy is asked with its key (services/quota/room.ts; change-prover).
 *   2026-12-26 — The picture of an agent the node hides is not copied (services/known/agent-records.ts).
 *   2026-12-26 — The tool manifest of an app that opens for some answers those people, and anybody else
 *     only with the tools for sale (services/app-rights/tools-manifest-reach.ts appRecordFor).
 *   2026-12-26 — A listing's address that is not http or https is copied with its record (security review U8).
 *   2026-12-26 — A copy follows the rules of the other writers: not over an archived record or into an
 *     archived workspace (409 ARCHIVED), not into a space the workspace does not declare (422), a new key
 *     counts against the key limit (413), and a crew definition only under its agent (403; security
 *     review portion 72, coherence C4).
 *   2026-12-26 — A copy onto a key of a kept skill version is measured with those versions counted
 *     (services/quota/quota.ts heldBytesFor; Jouni, 2026-12-26).
 *   2026-12-25 — The schema check names the namespace it writes to, whose account's own locks govern.
 *   2026-12-24 — A copy of another account's record gets its content risk marks as received content, off
 *     the request path (content/risk-intake.ts contentRiskAfterWrite).
 *   2026-12-23 — A copied crew model choice (crews.llm.*) passes the crew route's check
 *     (crews-record/llm-guard.ts crewModelWriteRefusal; security review portion 31, D5).
 *   2026-12-23 — The copy carries what its source says about AI (services/ai/provenance-copy.ts; security
 *     review portion 38, coherence C3).
 *   2026-12-22 — A copy never writes an AI job's record (utils/reserved-keys.ts isAiJobRecordKey;
 *     security review portion 33, F-c71e16ab30).
 *   2026-12-22 — Near the quota the write and its question are one step (services/quota/room.ts).
 *   2026-12-22 — A copy asks writtenKeyRefusal: an agent or an app copies no EXCHANGE listing, need or
 *     bid into its own namespace (security review portion 36, F-7e38adabc2).
 *   2026-12-22 — A copy over the caller's own record counts the difference; it counted both sizes
 *     (Jouni, 2026-12-22).
 *   2026-12-16 — A copy reads its source through the rule GET /v1/memory/:gaii/:key asks first
 *     (services/app-rights/tools-manifest-reach.ts): the tool manifest of an app the operator hid and the
 *     workspace links of an app behind an access code answer 404 to anyone but the app's account and
 *     an operator (decision 2026-12-17).
 *   2026-12-13 — A copy that raises a knowledge package manifest's record past what the operator's
 *     standing review allows is refused, 403 OPERATOR_REVIEW_LIMIT (security review 2026-12-13, F-13edda7f8b).
 *   2026-12-13 — A copy onto a record of the caller's that is public already, by a caller the publish gate
 *     asks the owner about, is held in its grouped request and answers 202 with `publish_request`; the
 *     public record stays as it is (services/publish-requests/public-update.ts).
 *   2026-12-12 — The copy asks the owner's other questions as POST /v1/memory does
 *     (services/memory/write-asks.ts): a copied welcome page switch that would make the page public,
 *     or a copied mail refinery definition, by a caller the node asks the owner about, is stored
 *     without that change and answers 202 with `publish_request` (unit review 2026-12-10, F-05a91f4298).
 *   2026-11-28 — A copied knowledge package manifest that newly names an organism the copier is not in
 *     is refused 400 NOT_ORGANISM_MEMBER, and the schema exemption asks the stored record's tags
 *     (services/knowledge-record/manifest-write.ts; secaudit2026nov26 F5, F9).
 *   2026-11-25 — A copy of a knowledge package manifest the manifest schema refuses is refused 422
 *     SCHEMA_VALIDATION_FAILED (services/knowledge-record/manifest-write.ts).
 *   2026-11-21 — A copy that writes an app tool manifest binding an action marked `decision: person`
 *     is refused 422 PERSON_DECIDES (services/app-tools-record/decision-binding.ts).
 *   2026-11-08 — The schema lock is asked with the caller: a CSM's own lock does not govern a caller that
 *     CSM's visibility refuses (secaudit2026nov08b round 15).
 *   v1.3.2 — 2026-11-05 — A copy at visibility 'group' onto a record that has no group is refused with
 *     400 INVALID_INPUT: this route takes no group id (storage/memory-sharing.ts).
 *   v1.3.1 — 2026-10-24 — The shared anonymous agent copies only anonymous.* keys (403 FORBIDDEN, the
 *     answer POST /v1/memory gives), so a copy no longer writes its public or members records outside
 *     that namespace (secaudit2026oct22).
 *   v1.3.0 — 2026-10-18 — A copy that would be readable wider than its source's label or its own
 *     place allows is refused with 409 LABEL_CAPS_AUDIENCE before anything is written (plan
 *     doc-mvdipuyqraas, L3.2).
 *   v1.2.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, a copy asked
 *     public lands at 'members' with the warning PUBLIC_IS_SIGNED_IN_HERE, before the publish gate
 *     (services/closed-node-level.ts, plan V1.6).
 *   v1.1.0 — 2026-10-18 — The copy asks the publish gate (services/memory-publish-gate.ts, the gate
 *     POST /v1/memory asks): a copy made public by a caller the node asks the owner about lands at the
 *     level the caller's record had (a new one: private) and answers 202 with `publish_request`; a
 *     caller with nobody on this node to ask is refused with 403 PUBLISH_NOT_ALLOWED (plan
 *     doc-mvcn6c7e4e5q, V4).
 *   v1.0.0 — 2026-10-18 — Extracted from src/routes/memory/bulk.ts (max-file-lines).
 */

import type { Router } from 'express';
import type { AiProvenanceRecordRow, MemoryRecord } from '../../storage/interface.js';
import { canonicalJson, memoryContentBytes } from '../../utils/memory-content.js';
import { storeHeldProvenance } from '../../services/ai-provenance/provenance.js';
import { provenanceForCopy } from '../../services/ai/provenance-copy.js';
import { requireAuth, requireRole, requireScope } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { recordMemoryTouch } from '../../services/value/write-tally-buffer.js';
import { checkMemoryQuota, heldBytesFor } from '../../services/quota/quota.js';
import { memoryRoom, writeInRoom } from '../../services/quota/room.js';
import { schemaUrlOf, validateMemoryWrite } from '../../services/schema-validator.js';
import { emitResourceUpdated, emitResourceListChanged } from '../../services/resource-events.js';
import { emitRecordChange } from '../../services/event-bus.js';
import { appMayWriteKey, isReservedInEveryNamespace, reservedKeyRefusalText, writtenKeyRefusal } from '../../utils/reserved-keys.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { presentMemory } from '../../services/classification/present-memory.js';
import { readerFor } from '../../services/classification/reader.js';
import { memoryTarget } from '../../services/classification/labels.js';
import { carryLabelToCopy, CopyLabelError } from '../../services/classification-answer/exits.js';
import { ownDoorRefusal } from '../../utils/own-door-keys.js';
import { odpsWriteRefusal } from '../../services/exchange/odps-write.js';
import { legacyPacingWriteRefusal } from '../../services/morsel/legacy-pacing-write.js';
import { knowledgeManifestWriteRefusal, knowledgeManifestAudienceRefusal } from '../../services/knowledge-record/manifest-write.js';
import { decisionToolRefusal } from '../../services/app-tools-record/decision-binding.js';
import { crewSitesWriteRefusal } from '../../services/crews/def-store.js';
import { misdirectedCrewKey } from '../../services/crews-record/def-envelope.js';
import { isKeyArchived, RECORD_ARCHIVED } from '../../services/archive-record/state.js';
import { undeclaredSpaceForKey } from '../../services/place/undeclared-space.js';
import { heldEchoRefusal, withoutRiskMark } from '../../services/content-risk/risk-echo.js';
import { newKeyRefusal } from '../../services/memory/ceilings.js';
import { crewModelWriteRefusal } from '../../services/crews-record/llm-guard.js';
import { classifyAfterWrite } from '../../services/classification/classify-on-write.js';
import { contentRiskAfterWrite } from '../../services/content/risk-intake.js';
import { isForeignPrincipal, ownerGhiiOf } from '../../utils/gaii.js';
import { isStoredVisibility, organismVisibilityRefusal } from '../../services/place/visibility.js';
import { STORED_VISIBILITY_WORDS } from '../../utils/visibility-words.js';
import { memoryGroupRefusal, memoryWorkspaceRefusal } from '../../storage/memory-sharing.js';
import { isRaiseToPublic } from '../../services/publishing/publish-gate.js';
import { keptMemoryLevel, fileMemoryPublishRequest, memoryCapRefusal } from '../../services/memory-gate/publish-gate.js';
import { holdMemoryUpdate, memoryContentChanges, publicUpdateAsker } from '../../services/publish-requests/public-update.js';
import { memoryWriteAsks, fileMemoryWriteAsks } from '../../services/memory/write-asks.js';
import { callerOf } from '../../middleware/caller.js';
import { factsWriterOf, organismWriteRefusalFor, routePublishAsk } from './batch-guards.js';
import { companyFactsWriteRefusal } from '../../services/company/company-facts-key.js';
import { closedNodeLevel, closedNodeWarnings } from '../../services/closed-node-level.js';
import { type MemoryRouteCtx, isAnonymousGaii } from './shared.js';
import { withoutHiddenAgents } from '../../services/known/agent-records.js';
import { appRecordFor } from '../../services/app-rights/tools-manifest-reach.js';
import { withheldMemoryOpenTo } from '../../services/extension/withheld.js';
import { keptFromReader, recordTarget } from '../../services/known/withheld.js';

export function registerCopyRoute(router: Router, ctx: MemoryRouteCtx): void {
  const { config, storage, resolve } = ctx;
  const organismWriteRefusal = organismWriteRefusalFor(ctx);

  // POST /v1/memory/copy — copy a public memory entry from another user to your own memory
  router.post('/v1/memory/copy', requireAuth(), requireRole('agent'), requireScope('memory:write'), async (req, res) => {
    const callerGaii = resolve(req);
    const { source_gaii, key, visibility: targetVis } = req.body as {
      source_gaii: string; key: string; visibility?: string;
    };

    if (!source_gaii || !key) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'source_gaii and key are required'));
      return;
    }
    // None given (an empty one too) means private, below.
    if (targetVis && !isStoredVisibility(targetVis)) {
      res.status(400).json(error(config.nodeId, 'INVALID_INPUT', `visibility must be one of: ${STORED_VISIBILITY_WORDS.join(', ')}, or "organism:<organism id>"`));
      return;
    }
    // Anonymous namespace enforcement, as POST /v1/memory (crud.ts): the copy lands under the caller's
    // own name with the source's key, so the shared anonymous agent copies only anonymous.* keys.
    if (isAnonymousGaii(callerGaii) && !key.startsWith('anonymous.')) {
      res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous agents can only write to keys prefixed with "anonymous."'));
      return;
    }
    // ONE CAPABILITY, ONE DOOR: a copy would hand a Design Book part over as the caller's own, past the
    // Book's own door, which benches a component again before it hands one out (utils/own-door-keys.ts).
    const ownDoor = ownDoorRefusal(source_gaii, key, config.nodeId);
    if (ownDoor) {
      res.status(403).json(error(config.nodeId, ownDoor.code, ownDoor.message, 403, { door: ownDoor.door }));
      return;
    }
    // The porting path writes its pointer as a PUBLIC record, so this door could copy another
    // identity's into the caller's own namespace under the same key. Refused like every write door.
    // So is an EXCHANGE listing, need or bid by an agent or an app, which a copy of a public one would be.
    const refusal = writtenKeyRefusal(key, req.auth!);
    if (refusal) {
      res.status(403).json(error(config.nodeId, refusal.code, refusal.message));
      return;
    }
    const facts = await companyFactsWriteRefusal({ storage, config }, callerGaii, key, factsWriterOf(req, config.nodeId));
    if (facts) {
      res.status(facts.status).json(error(config.nodeId, facts.code, facts.message, facts.status, facts.details));
      return;
    }
    // Nor may a copy make an AI job's record, which the node runs, in the caller's own namespace.
    // Nor a package's record list, which the installer writes.
    if (isReservedInEveryNamespace(key) && !appMayWriteKey(req.auth!.roles, key)) {
      res.status(403).json(error(config.nodeId, 'RESERVED_KEY', reservedKeyRefusalText(key)));
      return;
    }
    // An `agents.` key names the agent by its name, never by its identity (utils/agent-key-address.ts).
    const misaddressed = agentKeyRefusal(key);
    if (misaddressed) {
      res.status(400).json(error(config.nodeId, misaddressed.code, misaddressed.message));
      return;
    }
    // The copy lands under the caller's own name with the source's key, so an organism key is a
    // write into that organism like any other, and gets the organism rule's answer.
    const orgRefusal = await organismWriteRefusal(req, callerGaii, key);
    if (orgRefusal) {
      res.status(orgRefusal.status).json(error(config.nodeId, orgRefusal.code, orgRefusal.message));
      return;
    }
    // An archived organism or workspace, and a space the workspace does not declare, take no copy either.
    if (key.startsWith('organism.')) {
      const guard = await isKeyArchived(storage, key);
      if (guard.archived) {
        res.status(409).json(error(config.nodeId, 'ARCHIVED', `This ${guard.level} is archived (read-only). Unarchive it before writing.`));
        return;
      }
      const undeclared = await undeclaredSpaceForKey(storage, key, { audience: req.auth!.roles.includes('ecosystem') ? 'writer' : 'member' });
      if (undeclared) {
        res.status(undeclared.status).json(error(config.nodeId, undeclared.code, undeclared.message, undeclared.status, undeclared.details));
        return;
      }
    }
    // A copy made visible to one organism names an organism the caller's account is a member of.
    const audience = await organismVisibilityRefusal(storage, targetVis, { identity: callerGaii, federated: isForeignPrincipal(req.auth) });
    if (audience) {
      res.status(audience.status).json(error(config.nodeId, audience.code, audience.message));
      return;
    }

    // A copy is a read first: public only, then the one presentation of a memory value (the
    // classification reader and the credential mask), so a record this caller may not see answers
    // 404 exactly as an absent one (TARGET-082 review).
    // The records of an app that does not open for this caller answer as on GET /v1/memory/:gaii/:key:
    // absent, or with the tools for sale (services/app-rights/tools-manifest-reach.ts). So does what the node
    // keeps about an agent it hides (services/known/agent-records.ts).
    const found = await storage.getMemory(source_gaii, key);
    const agentHidden = !!found && (await withoutHiddenAgents(storage, config, [found], { principal: callerGaii, auth: req.auth })).length === 0;
    // And what the node withholds (services/known/withheld.ts), except an extension's memory to its buyers.
    const kept = !!found && await keptFromReader(storage, found.ownerGaii, recordTarget(found), { principal: callerGaii, auth: req.auth })
      && !await withheldMemoryOpenTo({ storage, config }, found.ownerGaii, callerGaii, req.auth);
    const stored = found && !agentHidden && !kept
      ? await appRecordFor(storage, config, found, { owner: req.auth!.owner as string, auth: req.auth }) : null;
    const presented = stored && stored.visibility === 'public'
      ? await presentMemory(readerFor({ storage, config }, req.auth), stored) : null;
    if (!stored || !presented) {
      res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public memory entry not found'));
      return;
    }
    // Under an organism's key a held item without its words replaces nothing, and the read's risk field
    // is not stored, as on every other write (services/content-risk/risk-echo.ts).
    const echo = await heldEchoRefusal({ storage, config }, callerOf(req, config.nodeId, storage), [{ key, value: presented.value }]);
    if (echo) { res.status(echo.status).json(error(config.nodeId, echo.code, echo.message, echo.status, echo.details)); return; }
    const sourceRecord = key.startsWith('organism.') ? { ...presented, value: withoutRiskMark(presented.value) } : presented;

    // A schema lock holds on the copy as on every other write: the copy lands under the caller's own
    // key, so it is validated against the schema that key falls under (feature-list audit #51). A CSM's
    // own lock does not govern a caller that CSM's visibility refuses (round 15).
    const copyValidation = await validateMemoryWrite(key, sourceRecord.value, storage, undefined, req.auth ?? null, callerGaii);
    if (!copyValidation.valid) {
      res.status(422).json(error(config.nodeId, 'SCHEMA_VALIDATION_FAILED',
        copyValidation.schemaKey
          ? 'The copied value does not match the schema locked on this key. Read the schema at schema_url; the copy is stored only when the value matches it.'
          : 'The space this key is in does not take a direct write. The violations say why and what to call instead.', 422, {
          key,
          violations: copyValidation.errors,
          ...schemaUrlOf(copyValidation),
        }));
      return;
    }

    const sourceBytes = Buffer.byteLength(JSON.stringify(sourceRecord.value), 'utf8');
    // A copy over a record of the caller's own replaces it, so only the difference counts, and one that
    // adds past the quota is refused, as every memory write is (services/quota/quota.ts).
    const existing = await storage.getMemory(callerGaii, key);
    if (existing?.archived) { res.status(409).json(error(config.nodeId, 'ARCHIVED', RECORD_ARCHIVED)); return; }
    // A new key counts against the key limit. The value may be larger than one memory value: a copied
    // skill file can be, so only the byte quota below bounds it.
    const noKey = existing ? null : await newKeyRefusal({ storage, config }, callerGaii);
    if (noKey) { res.status(noKey.status).json(error(config.nodeId, noKey.code, noKey.message)); return; }
    // A crew definition lands only under the agent it names, as on every other write (crews-record/def-envelope.ts).
    const misdirected = misdirectedCrewKey(key, callerGaii, targetVis || 'private');
    if (misdirected) { res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', misdirected)); return; }
    const replacedBytes = existing ? Buffer.byteLength(JSON.stringify(existing.value), 'utf8') : 0;
    const measuredAt = performance.now();
    const quotaCheck = await checkMemoryQuota(config, storage, callerGaii, sourceBytes, replacedBytes, await heldBytesFor(config, storage, callerGaii, [key]));
    if (!quotaCheck.allowed) {
      // 413, the status every other memory write answers for the same condition (DATA-26): 429 is a
      // rate limit, which a client retries after a wait, and a full quota does not empty with time.
      res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', quotaCheck.reason!));
      return;
    }

    const now = new Date().toISOString();
    // The value is a stored record's, so an address in it from before a limit is copied as it is.
    const odps = odpsWriteRefusal(key, sourceRecord.value, existing?.value, { restoring: true });
    if (odps) { res.status(odps.status).json(error(config.nodeId, odps.code, odps.message, odps.status, odps.details)); return; }
    const legacyPacing = legacyPacingWriteRefusal(key, sourceRecord.value, { restoring: true });
    if (legacyPacing) { res.status(legacyPacing.status).json(error(config.nodeId, legacyPacing.code, legacyPacing.message)); return; }
    const badManifest = knowledgeManifestWriteRefusal(key, sourceRecord.value, sourceRecord.tags, existing?.value, existing?.tags);
    if (badManifest) { res.status(badManifest.status).json(error(config.nodeId, badManifest.code, badManifest.message, badManifest.status, badManifest.details)); return; }
    // A copied manifest names only an organism the copier is in (secaudit2026nov26 F5).
    // The copy's own level counts too, which an operator's restrict holds (security review 2026-12-13, F-13edda7f8b).
    const badAudience = await knowledgeManifestAudienceRefusal(storage, key, sourceRecord.value, sourceRecord.tags, req.auth!, existing?.value, existing?.tags,
      { after: targetVis || 'private', before: existing?.visibility });
    if (badAudience) { res.status(badAudience.status).json(error(config.nodeId, badAudience.code, badAudience.message)); return; }
    const decisionTool = await decisionToolRefusal(storage, callerGaii, key, sourceRecord.value);
    if (decisionTool) { res.status(decisionTool.status).json(error(config.nodeId, decisionTool.code, decisionTool.message, decisionTool.status, decisionTool.details)); return; }
    const sites = await crewSitesWriteRefusal(storage, key, callerGaii, sourceRecord.value, req.auth!);
    if (sites) { res.status(403).json(error(config.nodeId, 'OWNER_APPROVES_SITES', sites)); return; }
    const crewModel = await crewModelWriteRefusal(storage, key, callerGaii, sourceRecord.value);
    if (crewModel) { res.status(crewModel.status).json(error(config.nodeId, crewModel.code, crewModel.message)); return; }
    const newVersion = existing ? existing.version + 1 : 1;

    // The publish gate (plan doc-mvcn6c7e4e5q, V4), as POST /v1/memory asks it: a copy that makes the
    // caller's record public, by a caller the node asks the owner about, lands at the level the record
    // had (a new one: private) and the request is filed after the write.
    // Before it, the closed node (plan V1.6): a copy made public there lands at 'members' and says so.
    const closed = closedNodeLevel(config, (targetVis as MemoryRecord['visibility']) || 'private', 'members' as const, { from: existing?.visibility });
    // A copy takes no group id and no workspace, so a copy at 'group' or 'workspace' lands on a record that
    // has one (storage/memory-sharing.ts).
    const noGroup = memoryGroupRefusal(closed.level, undefined, existing) ?? memoryWorkspaceRefusal(closed.level, existing?.workspaceRef, existing);
    if (noGroup) { res.status(noGroup.status).json(error(config.nodeId, noGroup.code, noGroup.message)); return; }
    // The label's audience cap (plan doc-mvdipuyqraas, L3.2), before the publish gate and before the
    // label is carried: the source's label (which the copy takes) and the copy's own place both count.
    const capped = await memoryCapRefusal({ storage, config }, callerOf(req, config.nodeId, storage),
      [memoryTarget(stored.ownerGaii, key), memoryTarget(callerGaii, key)], closed.level, existing?.visibility, 'POST /v1/memory/copy');
    if (capped) {
      res.status(capped.status).json(error(config.nodeId, capped.code, capped.message));
      return;
    }
    // The group or the workspaces of the record it lands on are kept by storage, as it writes.
    let level: Pick<MemoryRecord, 'visibility' | 'groupId' | 'workspaceRef'> = { visibility: closed.level };
    let requester: Extract<ReturnType<typeof routePublishAsk>, { kind: 'ask' }>['requester'] | null = null;
    if (isRaiseToPublic(existing?.visibility, level.visibility)) {
      const ask = routePublishAsk({ storage, config }, req);
      if (ask.kind === 'refused') {
        res.status(ask.status).json(error(config.nodeId, ask.code, ask.message));
        return;
      }
      if (ask.kind === 'ask') {
        requester = ask.requester;
        const kept = keptMemoryLevel(existing);
        level = { visibility: kept.visibility, ...(kept.groupId ? { groupId: kept.groupId } : {}), ...(kept.workspaceRef ? { workspaceRef: kept.workspaceRef } : {}) };
      }
    }
    // The owner's other questions, as POST /v1/memory asks them (services/memory/write-asks.ts): a
    // copied welcome page switch or mail refinery definition stores everything but the change asked
    // about, and the request is filed after the write (unit review 2026-12-10, F-05a91f4298).
    const who = callerOf(req, config.nodeId, storage);
    const asked = await memoryWriteAsks({ storage, config }, {
      principal: who.principal, targetGaii: callerGaii, roles: who.roles, scopes: who.scopes, federated: who.visitor,
      ...(req.auth!.app ? { app: req.auth!.app } : {}),
    }, key, sourceRecord.value);
    if ('refused' in asked) {
      res.status(asked.refused.status).json(error(config.nodeId, 'PUBLISH_NOT_ALLOWED', asked.refused.message));
      return;
    }
    const value = asked.value;

    // The copy keeps its source's classification (never lower), set before the bytes land so the
    // copy is never readable under a lower label. A label the copy's policy lacks refuses the copy.
    let carried: string | null;
    try {
      carried = (await carryLabelToCopy({ storage, config }, memoryTarget(stored.ownerGaii, key), memoryTarget(callerGaii, key))).carried;
    } catch (err) {
      if (!(err instanceof CopyLabelError)) throw err;
      res.status(403).json(error(config.nodeId, err.code, err.message));
      return;
    }

    // The copy says about AI what its source says (services/ai/provenance-copy.ts), as it keeps the
    // source's label: without this an AI-made record lost its statement the moment somebody copied it.
    const held: AiProvenanceRecordRow[] = [];
    const aiProvenanceId = await provenanceForCopy(storage, config, {
      sourceId: stored.aiProvenanceId, principal: callerGaii, content: memoryContentBytes(value),
      unchanged: canonicalJson(value) === canonicalJson(stored.value),
      pipeline: 'rest.memory_copy', visibility: level.visibility, held,
    });

    // New content for a record of the caller's that is public already, by a caller the publish gate
    // asks the owner about: held in its grouped request, the public record stays as it is
    // (services/publish-requests/public-update.ts).
    if (existing?.visibility === 'public' && level.visibility === 'public' && memoryContentChanges(existing, value, sourceRecord.tags || [])) {
      const asker = publicUpdateAsker({ storage, config }, who, req.auth!.app);
      if (asker) {
        await storeHeldProvenance(storage, held);
        const out = await holdMemoryUpdate({ storage, config }, asker, existing, {
          value, tags: sourceRecord.tags || [], ttlHours: null, ...(aiProvenanceId ? { aiProvenanceId } : {}),
        });
        if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message)); return; }
        res.status(202).json(success(config.nodeId, {
          publish_request: out.publishRequest, key, copied_from: source_gaii, version: existing.version, visibility: existing.visibility,
          ...(carried ? { classification: carried } : {}),
        }));
        return;
      }
    }

    // Asked once more as it is written when the namespace is nearly full (services/quota/room.ts).
    const room = memoryRoom({ storage, config }, callerGaii, sourceBytes - replacedBytes, req.auth!, { bytes: quotaCheck.currentBytes, at: measuredAt }, [key]);
    const landed = await writeInRoom({ storage, config }, room, () => storage.setMemory({
      key,
      ownerGaii: callerGaii,
      value,
      ...level,
      tags: sourceRecord.tags || [],
      ttlHours: null,
      version: newVersion,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      ...(aiProvenanceId ? { aiProvenanceId } : {}),
    }));
    if (!landed.ok) { res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', landed.reason)); return; }
    await storeHeldProvenance(storage, held);

    recordMemoryTouch({ ownerGaii: callerGaii, key, writerPrincipal: callerGaii, kind: 'write' });
    // Write-time classification of the copy (TARGET-082 V3): scheduled, never awaited.
    classifyAfterWrite({ storage, config }, callerGaii, key, value);
    // Another account's words are content from outside: their risk marks are written beside the copy.
    if (ownerGhiiOf(stored.ownerGaii) !== ownerGhiiOf(callerGaii)) {
      contentRiskAfterWrite({ storage, config }, { kind: 'memory', owner: callerGaii, key }, { point: 'intake' });
    }

    emitResourceUpdated(callerGaii, `aimeat://memory/${encodeURIComponent(key)}`);
    emitResourceListChanged(callerGaii);

    // The request the gate asked for, now that the copy it names is stored.
    const filed = requester
      ? await fileMemoryPublishRequest({ storage, config }, requester, { ownerGaii: callerGaii, key, version: newVersion, visibility: level.visibility })
      : null;
    const filedAsks = asked.asks.length ? await fileMemoryWriteAsks({ storage, config }, asked.asks) : null;
    const publishRequest = (filed?.ok ? filed.publishRequest : undefined) ?? filedAsks?.publishRequest;
    const notAsked = [...(filed && !filed.ok ? [filed.warning] : []), ...(filedAsks?.warnings ?? [])];

    res.status(publishRequest ? 202 : 200).json(success(config.nodeId, {
      ...(publishRequest ? { publish_request: publishRequest } : {}),
      key,
      copied_from: source_gaii,
      version: newVersion,
      visibility: level.visibility,
      ...(carried ? { classification: carried } : {}),
      ...(notAsked.length ? { warnings: notAsked } : closedNodeWarnings(closed.warning)),
    }));
    emitRecordChange('memory', callerGaii, level.visibility, ...(existing ? [existing.visibility] : []));
  });
}
