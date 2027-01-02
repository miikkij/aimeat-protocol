/**
 * @file src/services/memory-patch/patch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Apply a JSON Merge Patch (RFC 7386) to one memory record: the one implementation behind
 *   PATCH /v1/memory/:key and aimeat_memory_write with `patch` on both MCP surfaces. Moved unchanged
 *   from routes/memory/patch.ts on 2026-11-09, so a partial update from an AI passes every gate the
 *   REST door passes (the backend rule "one capability, one implementation").
 *
 *   HOW IT IS SAFE. Read, merge, then compare-and-swap; on a losing swap, read again and re-merge.
 *   `setMemoryIfVersion` covers every write after the first and `createMemoryIfAbsent` the first,
 *   so a writer that loses the race applies its subtree on top of the winner's rather than over it.
 *
 *   WHAT IT DELIBERATELY IS NOT. Not a lock, and not element-wise for arrays: an array in the patch
 *   replaces the array in the record, per RFC 7386. A `null` in the patch REMOVES that field.
 *
 *   A RECORD THAT IS NOT AN OBJECT IS NOT MERGED INTO (2026-11-09). RFC 7386 replaces a non-object
 *   target with an object, so a patch on a record holding a string, a number or a list threw that
 *   value away and stored the patch alone. That is never what a partial update means, and an AI that
 *   guessed a record's shape wrong lost its content. Refused with 409 NOT_AN_OBJECT; a whole new
 *   value is written with POST /v1/memory or aimeat_memory_write's `value`.
 * @structure MAX_MERGE_ATTEMPTS · MERGE_BACKOFF_MS · MemoryPatchInput · MemoryPatchResult · patchMemoryRecord()
 * @usage
 *   const out = await patchMemoryRecord({ storage, config, stats, peers }, { auth: req.auth!, caller, reader, organismChecked: true }, input);
 * @version-history
 *   2027-01-02 — A patch to `workspace` of a record with no workspace is refused, as a whole write is
 *     (Core DATA-06).
 *   2026-12-29 — The memory-write event names the writer.
 *   2026-12-29 — A package manifest stored with sharing.morsel_price is patched under the new name (node 5.0.0).
 *   2026-12-27 — The key limit is the account's own when the operator gave it one (consumer accounts phase 6).
 *   2026-12-27 — A patch takes the tags the record already has whatever their number (utils/memory-tags.ts).
 *   2026-12-26 — A patch of a company's public facts asks company:write (F-625e24d7b2).
 *   2026-12-27 — With quota.per_account the key limit is the whole account's (consumer accounts phase 5).
 *   2026-12-26 — The limit of `ttl_hours` is the one of every write (100 years, and the lifetime the record
 *     has is accepted); a second one of a year was here (utils/memory-lifetime.ts).
 *   2026-12-26 — The room of a patch is asked with its key (services/quota/room.ts; change-prover).
 *   2026-12-26 — A merge that turns a team's approval gate off, by anything but a person in person, waits
 *     for a lead (team-record/gate-hold.ts teamRecordWriteGate; security review portion 80).
 *   2026-12-26 — `ttl_hours: null` keeps the record with no end, and a lifetime that would delete the record
 *     at once is refused (utils/memory-lifetime.ts; security review U8, C3 and C4). So is a new signal of an
 *     agent's offers over SIGNAL_LIMITS (utils/signal-limits.ts).
 *   2026-12-26 — A patch follows three more rules of a whole-value write: the limits of tags, visibility
 *     and ttl_hours (400 INVALID_INPUT), the refusal of a held item written back without its words (409
 *     CONTENT_HELD), and a crew definition only under the agent it names (security review portion 72,
 *     F-504bcd2840, F-92a5d6a502).
 *   2026-12-26 — A patch of a key of a kept skill version is measured with those versions counted
 *     (services/quota/quota.ts heldBytesFor; Jouni, 2026-12-26).
 *   2026-12-25 — A patch over a deleted record goes on from its version and keeps its history, as POST
 *     does (security review portion 59, F-a49a7a1ec5).
 *   2026-12-25 — The schema check names the namespace it writes to, whose account's own locks govern.
 *   2026-12-25 — An app's automation recipe is told who wrote the key (security review portion 54, F-d31214f42f).
 *   2026-12-24 — A patch whose answer carries the person's record is noted for their feed line (security review, item 49.5).
 *   2026-12-23 — A patched crew model choice (crews.llm.*) passes the crew route's check on the merged
 *     value (crews-record/llm-guard.ts crewModelWriteRefusal; security review portion 31, D5).
 *   2026-12-22 — The refusal of an AI job's record names the job endpoints (reservedKeyRefusalText).
 *   2026-12-22 — Near the quota the write and its question are one step (services/quota/room.ts).
 *   2026-12-22 — The refusal of a reserved key says what writes an EXCHANGE listing, need or bid instead
 *     (reservedKeyRefusalText; security review portion 36, F-7e38adabc2).
 *   2026-12-15 — A patch takes a provenance declaration (`declaredProvenance`) or an existing record's id
 *     (`declaredProvenanceId`), stamped on the merged value as POST /v1/memory stamps a whole value; a
 *     declaration the caller may not make is refused 403 SCOPE_DENIED before anything is read. The answer
 *     names the merged value's provenance record (`ai_provenance_id`), and echoes a declaration.
 *   2026-12-14 — A merge held for the owner records the app that made it, so the approval marks the
 *     record with that app and not with the earlier writer's (F-e3bb6cd709).
 *   2026-12-13 — The memory change event names the merged key (decision 7 of 2026-12-13).
 *   2026-12-13 — A merge that raises a knowledge package manifest's record past what the operator's
 *     standing review allows is refused, 403 OPERATOR_REVIEW_LIMIT (security review 2026-12-13, F-13edda7f8b).
 *   2026-12-13 — A merge into a public record whose writer already has a change of it waiting merges onto
 *     that held change (two patches in a row lost the first one's fields), and holds only while that
 *     held change is still the one waiting; a lost race reads again within the merge attempts.
 *   2026-12-13 — A merge into a record that is public already, by a caller the publish gate asks the owner
 *     about, is held in the writer's grouped request and answers 202; the record stays as it is
 *     (services/publish-requests/public-update.ts; finding f-portionm2-public-bytes-replace).
 *   2026-12-12 — A patch of an organism structure key (a `meta.` part) meets the agent policy with the
 *     merged value, so an approval passes that value and no other
 *     (wish-hyv-ksynt-pyynt-n-ytt-muutoksen-ja-kelpaa-vain-siihen).
 *   2026-12-03 — An organism key's patch meets the organism's and the workspace's agent policy
 *     (services/place/agent-policy.ts).
 *   2026-12-01 — The key-limit refusal says that published workspace records hold keys too.
 *   2026-11-28 — A merge into a knowledge package manifest that newly names an organism the writer is
 *     not in is refused 400 NOT_ORGANISM_MEMBER, and the schema exemption asks the stored record's tags
 *     (services/knowledge-record/manifest-write.ts; secaudit2026nov26 F5, F9).
 *   2026-11-27 — MAX_MERGE_ATTEMPTS 6 → 12: twelve simultaneous writers all land whatever the timing.
 *   2026-11-26 — A patch as the person by an operator service's agent is fenced by its entry's prefixes.
 *   2026-11-25 — A merge that turns a knowledge package manifest into one the manifest schema refuses
 *     is refused 422 SCHEMA_VALIDATION_FAILED (services/knowledge-record/manifest-write.ts).
 *   2026-12-08 — A merge through an app grant marks the record with the app's stable id (writtenByApp).
 *   2026-11-21 — A merge that writes an app tool manifest binding an action marked `decision: person`
 *     is refused 422 PERSON_DECIDES (services/app-tools-record/decision-binding.ts).
 *   v1.0.0 — 2026-11-09 — Moved from routes/memory/patch.ts (its history there); a record whose value
 *     is not an object is refused with 409 NOT_AN_OBJECT; a writer that lost the swap waits a random,
 *     growing moment (MERGE_BACKOFF_MS) before it reads again.
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import type { ContentReader } from '../classification/reader.js';
import type { StatsCollector } from '../stats.js';
import type { PeerInfo } from '../federation.js';
import { resolveIdentity, isForeignPrincipal, ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { organismVisibilityRefusal } from '../place/visibility.js';
import { teamRecordWriteGate } from '../team-record/gate-hold.js';
import { memoryGroupRefusal, memoryWorkspaceRefusal } from '../../storage/memory-sharing.js';
import { lifetimeFormProblem, lifetimeRefusal } from '../../utils/memory-lifetime.js';
import { isRaiseToPublic } from '../publishing/publish-gate.js';
import { memoryVisibilityDefault } from '../content-defaults.js';
import { closedNodeLevel, type ClosedNodeWarning } from '../closed-node-level.js';
import { signedInOnly } from '../../config/visibility.js';
import { publishAskOf, fileAsk, publishRequestedBody } from '../publish-requests/ask.js';
import { heldMemoryChangeFor, holdMemoryMerge, memoryContentChanges, publicUpdateAsker } from '../publish-requests/public-update.js';
import { memoryCapRefusal } from '../memory-gate/publish-gate.js';
import { continueOrCreate } from '../memory/first-write.js';
import { memoryTarget } from '../classification/label-rows.js';
import { recordMemoryTouch } from '../value/write-tally-buffer.js';
import { tallyWriterOf } from '../value/tally-writer.js';
import { checkMemoryQuota, heldBytesFor } from '../quota/quota.js';
import { countsTogether, keysTogetherWords, memoryTotalsOf } from '../quota-record/account-scope.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { memoryRoom, writeInRoom } from '../quota/room.js';
import { checkMemoryQuotaAlarm, PUBLISHED_RECORDS_COUNT } from '../quota/alarm.js';
import { schemaUrlOf, validateMemoryWrite } from '../schema-validator.js';
import { emitResourceUpdated, emitResourceListChanged } from '../resource-events.js';
import { enqueueMemoryReplication } from '../memory/replication.js';
import { logger } from '../../utils/logger.js';
import { emitChange, emitMemoryWritten, emitRecordChangeAt } from '../event-bus.js';
import { reconcileAfterSourceWrite } from '../exchange/projection.js';
import { nodeContext } from '../node/context.js';
import { emitEcosystemMemoryWrite } from '../ecosystem/events.js';
import { runAutomationRecipesForWrite } from '../ecosystem/automation.js';
import { ecoMayWriteKey } from '../ecosystem-record/access.js';
import { appMayWriteKey, isServerWrittenKey, reservedKeyRefusalText, serverWrittenKeyRefusal } from '../../utils/reserved-keys.js';
import { misdirectedCrewKey } from '../crews-record/def-envelope.js';
import { heldEchoRefusal, withoutRiskMark } from '../content-risk/risk-echo.js';
import { crewSitesWriteRefusal } from '../crews/def-store.js';
import { crewModelWriteRefusal } from '../crews-record/llm-guard.js';
import { agentKeyRefusal } from '../../utils/agent-key-address.js';
import { isSecretRecordKey, secretRecordWriteRefusal } from '../secret/records.js';
import { companyFactsWriteRefusal } from '../company/company-facts-key.js';
import { presentMemory } from '../classification/present-memory.js';
import { classifyAfterWrite } from '../classification/classify-on-write.js';
import { resolveWriteTarget, type WriteTargetAuth } from '../record/write-target.js';
import { operatorServiceWriteRefusal } from '../operator-services/write-fence.js';
import { readsAsOwner, visibleToSameOwnerReader, hiddenRecordRelabel, READ_AS_OWNER_SCOPE, READ_AS_OWNER_NOTE } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import { memoryWriteAsks, fileMemoryWriteAsks, type MemoryWriteAsk } from '../memory/write-asks.js';
import { isKeyArchived } from '../archive-record/state.js';
import { undeclaredSpaceForKey } from '../place/undeclared-space.js';
import { odpsWriteRefusal } from '../exchange/odps-write.js';
import { offerSignalsRefusal } from '../../utils/signal-limits.js';
import { legacyPacingWriteRefusal } from '../morsel/legacy-pacing-write.js';
import { manifestWithTollName } from '../morsel/toll-morsels-names.js';
import { isPackageManifestKey, knowledgeManifestWriteRefusal, knowledgeManifestAudienceRefusal } from '../knowledge-record/manifest-write.js';
import { decisionToolRefusal } from '../app-tools-record/decision-binding.js';
import { stableIdOfAppRef } from '../app-record/app-space-identity.js';
import { provenanceForWrite, provenanceDeclarationRefusal, storeHeldProvenance, type DeclaredProvenance } from '../ai-provenance/provenance.js';
import { provenanceWriteEcho } from '../ai/provenance-echo.js';
import { applyMergePatch } from '../../utils/json-merge-patch.js';
import { mediaKindOfValue } from '../../models/ai-provenance-schemas.js';
import { keepsHistory, HISTORY_KEEP } from '../context/history-keys.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { actOfKey } from '../place/agent-policy.js';
import { visibilityToZone, isAnonymousGaii, storedVisibilitySchema } from '../../utils/visibility-words.js';
import { SentMemoryTagsSchema } from '../../models/schemas.js';
import { batchTags } from '../../utils/memory-tags.js';
import { memoryContentBytes } from '../../utils/memory-content.js';

/**
 * How many times a losing writer re-reads and re-merges before giving up with a 409. A swap fails only
 * when another writer's swap landed in between, so N attempts let N writers that each patch once at
 * the same moment all land, whatever the timing. Twelve is the contention the E2E suite promises
 * (e2e-memory-patch-mcp, test 13). Six left that to the random wait, and on a slow PostgreSQL run
 * (nightly sweep, 2026-11-27) one of the twelve was refused after six attempts.
 */
export const MAX_MERGE_ATTEMPTS = 12;

/** The longest wait before the first retry, in ms; retry n waits up to n times this, at random. */
export const MERGE_BACKOFF_MS = 25;

export interface MemoryPatchDeps {
    storage: Storage;
    config: AimeatConfig;
    stats?: StatsCollector;
    peers?: Map<string, PeerInfo>;
}

export interface MemoryPatchWho {
    /** The credential's fields (a verified token, or an MCP session caller's auth). */
    auth: WriteTargetAuth & { app?: string };
    caller: CallerContext;
    /** The caller's classification reader, for the value echoed back. */
    reader: ContentReader;
    /** True when the organism namespace rule already ran (the REST route's workspace middleware). */
    organismChecked: boolean;
}

export interface MemoryPatchInput {
    key: string;
    patch: unknown;
    ifVersion?: unknown;
    visibility?: unknown;
    tags?: unknown;
    ttlHours?: unknown;
    ownerScope: boolean;
    /** What the caller said about how the merged value was made (already parsed). */
    declaredProvenance?: DeclaredProvenance;
    /** An existing provenance record of the caller's own account to attach. */
    declaredProvenanceId?: string;
}

export type MemoryPatchResult =
    | { ok: false; status: number; code: string; message: string; details?: unknown; scopeNeeded?: string[] }
    | { ok: true; status: 200 | 201 | 202; data: Record<string, unknown> };

const fail = (status: number, code: string, message: string, details?: unknown): MemoryPatchResult =>
    ({ ok: false, status, code, message, ...(details !== undefined ? { details } : {}) });

/** What a patch says about the record: the limits of PUT /v1/memory/:key, with the word `workspace` a
 *  record of a workspace already holds. The lifetime is utils/memory-lifetime.ts's, as for every write, and
 *  the number of tags is asked in the loop, where the tags the record has are known (utils/memory-tags.ts). */
const patchMetadataSchema = z.object({
    visibility: storedVisibilitySchema.nullish(),
    tags: SentMemoryTagsSchema.nullish(),
});

const typeName = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'list' : typeof v);

/** Merge `input.patch` into the record at `input.key`. */
export async function patchMemoryRecord(deps: MemoryPatchDeps, who: MemoryPatchWho, input: MemoryPatchInput): Promise<MemoryPatchResult> {
    const { storage, config, stats, peers } = deps;
    const { auth, caller: capCaller } = who;
    const { key, patch, ifVersion: if_version } = input;

    // A merge patch must be an object. RFC 7386 says a scalar patch REPLACES the whole document,
    // which is a legal merge patch and a terrible thing to receive by accident on a shared record.
    if (patch === undefined || patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
        return fail(400, 'INVALID_INPUT', 'patch must be a JSON object. A scalar or array patch would replace the whole record — use PUT or POST to do that deliberately.');
    }
    if (if_version !== undefined && (typeof if_version !== 'number' || !Number.isInteger(if_version) || if_version < 0)) {
        return fail(400, 'INVALID_INPUT', 'if_version must be a non-negative integer');
    }
    // The limit is asked further down, with the stored record: the lifetime it already has is accepted.
    const lifetimeForm = lifetimeFormProblem(input.ttlHours);
    if (lifetimeForm) return fail(400, 'INVALID_INPUT', lifetimeForm);
    const about = patchMetadataSchema.safeParse({ visibility: input.visibility, tags: input.tags });
    if (!about.success) {
        return fail(400, 'INVALID_INPUT', 'visibility must be a word a memory write takes, and tags a list of at most 20 tags of at most 64 characters each. Nothing was written.',
            { violations: about.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    }
    // null is as good as absent: the record keeps what it has.
    const visibility = about.data.visibility ?? undefined;
    const { tags } = about.data;
    const ttl_hours = input.ttlHours as number | null | undefined; // lifetimeFormProblem refused anything else
    // A declaration the caller may not make is refused before anything is read or merged, with the
    // same words and the same one-press address as a whole-value write (services/memory/write.ts).
    const declarationRefusal = await provenanceDeclarationRefusal(storage, {
        principal: resolveIdentity(auth, config.nodeId), declaredId: input.declaredProvenanceId, declared: input.declaredProvenance,
        enabled: config.aiProvenance, scopes: capCaller.scopes, baseUrl: config.baseUrl,
    });
    if (declarationRefusal) {
        return fail(403, 'SCOPE_DENIED', declarationRefusal.message,
            declarationRefusal.allowUrl ? { allow_url: declarationRefusal.allowUrl, one_press: true } : undefined);
    }

    // ── The same gate set POST /v1/memory runs, in the same order. ──
    if (auth.roles.includes('ecosystem') && !(await ecoMayWriteKey(storage, auth.sub, key))) {
        return fail(403, 'DATA_AREA_DENIED', `Write to "${key}" is not permitted by this app's data-area allowlist`);
    }
    const target = resolveWriteTarget({ auth }, config, input.ownerScope);
    if ('deny' in target) return fail(403, target.deny.code, target.deny.message);
    // An operator service's agent patches as the person only under its entry's prefixes (operator-services/write-fence.ts).
    if (target.delegatedOwnerWrite) {
        const fenced = await operatorServiceWriteRefusal(storage, config, auth.sub, key);
        if (fenced) return fail(fenced.status, fenced.code, fenced.message);
    }
    const gaii = target.gaii;

    // The organism namespace rule: the REST route ran it as middleware; the MCP door runs it here.
    if (!who.organismChecked && key.startsWith('organism.')) {
        // A structure write is asked about below, with the merged value it writes (`valueFollows`).
        const refusal = await checkOrganismNamespaceAccess({ storage, config }, {
            principal: auth.sub, owner: auth.owner, roles: auth.roles, scopes: auth.scopes,
        }, key, 'write', undefined, { act: 'auto', valueFollows: true });
        if (refusal) return fail(refusal.status, refusal.code, refusal.message, refusal.details);
    }
    // An organism key under a `meta.` part is structure, and the agent policy binds an approval of it
    // to the value written: asked with the merged value inside the write loop, before the write.
    const structureKey = key.startsWith('organism.') && actOfKey(key, auth.owner) === 'structure';

    if (isServerWrittenKey(key)) {
        const refusal = serverWrittenKeyRefusal(key);
        return fail(403, refusal.code, refusal.message);
    }
    const misaddressed = agentKeyRefusal(key);
    if (misaddressed) return fail(400, misaddressed.code, misaddressed.message);
    if (!appMayWriteKey(auth.roles, key, target.delegatedOwnerWrite, target.reservedAllowed)) {
        return fail(403, 'RESERVED_KEY', reservedKeyRefusalText(key));
    }
    if (isSecretRecordKey(key)) return fail(403, 'SECRET_RECORD', secretRecordWriteRefusal(key).message);
    const facts = await companyFactsWriteRefusal({ storage, config }, gaii, key, {
        principal: resolveIdentity(auth, config.nodeId), roles: auth.roles, scopes: auth.scopes ?? [], federated: auth.federated, app: auth.app,
    });
    if (facts) return fail(facts.status, facts.code, facts.message, facts.details);
    if (isAnonymousGaii(gaii) && !key.startsWith('anonymous.')) {
        return fail(403, 'FORBIDDEN', 'Anonymous agents can only write to keys prefixed with "anonymous."');
    }
    const audience = await organismVisibilityRefusal(storage, visibility, {
        identity: resolveIdentity(auth, config.nodeId), federated: isForeignPrincipal(auth),
    });
    if (audience) return fail(audience.status, audience.code, audience.message);

    const before = await storage.getMemory(gaii, key);
    // With owner_scope the record is the owner's. One this caller reads as absent is still its to merge
    // into, but who may read it is not, and the answer carries no value of it.
    const writer = resolveIdentity(auth, config.nodeId);
    const readsAll = gaii === writer || readsAsOwner(capCaller);
    const relabel = hiddenRecordRelabel(before, writer, readsAll, visibility);
    if (relabel) return { ok: false, status: 403, code: 'SCOPE_DENIED', message: relabel, scopeNeeded: [READ_AS_OWNER_SCOPE] };
    const capped = await memoryCapRefusal({ storage, config }, capCaller, [memoryTarget(gaii, key)],
        visibility ?? before?.visibility ?? memoryVisibilityDefault(config), before?.visibility, 'PATCH /v1/memory');
    if (capped) return fail(capped.status, capped.code, capped.message);
    const publishAsk = visibility === 'public' && !signedInOnly(config)
        ? publishAskOf({ storage, config }, capCaller, auth.app)
        : { kind: 'allowed' as const };
    if (publishAsk.kind === 'refused') return fail(publishAsk.status, publishAsk.code, publishAsk.message);
    let askedToPublish = false;
    let closedWarning: ClosedNodeWarning | null = null;

    if (key.startsWith('organism.')) {
        const guard = await isKeyArchived(storage, key);
        if (guard.archived) return fail(409, 'ARCHIVED', `This ${guard.level} is archived (read-only). Unarchive it before writing.`);
        const undeclared = await undeclaredSpaceForKey(storage, key, { audience: auth.roles.includes('ecosystem') ? 'writer' : 'member' });
        if (undeclared) return fail(undeclared.status, undeclared.code, undeclared.message, undeclared.details);
    }

    const MAX_VALUE_SIZE = config.memoryMaxValueSizeKb * 1024;
    const now = new Date().toISOString();

    let record: MemoryRecord | null = null;
    let created = false;
    let lastConflictVersion: number | undefined;
    let mergedSize = 0;
    let keyCountForAlarm: number | undefined;
    let bytesForAlarm = 0;
    // The provenance record of the attempt in hand, held until its swap lands (secaudit 2026-09, N2).
    let held: AiProvenanceRecordRow[] = [];
    let priorVisibility: string | undefined;
    let hiddenFromWriter = false;
    let writeAsks: MemoryWriteAsk[] = [];

    for (let attempt = 0; attempt < MAX_MERGE_ATTEMPTS && !record; attempt++) {
        // A writer that lost the swap waits a random, growing moment before it reads again, so writers
        // that collided once do not collide again in lockstep (PostgreSQL, measured 2026-11-09: twelve
        // simultaneous patches with no wait left five refused after six attempts).
        if (attempt > 0) await new Promise(r => setTimeout(r, Math.floor(Math.random() * MERGE_BACKOFF_MS * attempt)));
        held = [];
        // Re-read on EVERY attempt: a writer that lost the swap merges onto what the winner stored.
        const existing = await storage.getMemory(gaii, key);
        priorVisibility = existing?.visibility;
        hiddenFromWriter = !readsAll && !!existing && !visibleToSameOwnerReader(existing, writer);
        const closed = closedNodeLevel(config, visibility, 'members' as const, { from: existing?.visibility });
        closedWarning = closed.warning;
        askedToPublish = publishAsk.kind === 'ask' && isRaiseToPublic(existing?.visibility, closed.level);
        const wantVisibility = askedToPublish ? undefined : closed.level;
        const levelAfter = (wantVisibility ?? existing?.visibility
            ?? (askedToPublish ? 'private' : memoryVisibilityDefault(config))) as MemoryRecord['visibility'];
        const noGroup = memoryGroupRefusal(levelAfter, undefined, existing) ?? memoryWorkspaceRefusal(levelAfter, existing?.workspaceRef, existing);
        if (noGroup) return fail(noGroup.status, noGroup.code, noGroup.message);

        if (if_version !== undefined && (existing?.version ?? 0) !== if_version) {
            return fail(409, 'VERSION_CONFLICT', `Expected version ${if_version} but current is ${existing?.version ?? 0}`,
                { current_version: existing?.version ?? 0, your_version: if_version });
        }
        if (existing?.archived) return fail(409, 'ARCHIVED', 'This record is archived (read-only). Unarchive it before writing.');
        const badLifetime = lifetimeRefusal(input.ttlHours, existing);
        if (badLifetime) return fail(badLifetime.status, badLifetime.code, badLifetime.message);
        const counted = batchTags(tags, existing?.tags);
        if ('refused' in counted) return fail(400, 'INVALID_INPUT', `${counted.refused} Nothing was written.`);
        if (existing && existing.ownerGaii !== gaii) return fail(403, 'ACCESS_DENIED', 'You can only modify your own memory records');
        // A record that is not an object is not merged into (see the header).
        if (existing && (typeof existing.value !== 'object' || existing.value === null || Array.isArray(existing.value))) {
            return fail(409, 'NOT_AN_OBJECT',
                `"${key}" holds a ${typeName(existing.value)}, and a patch merges into an object. Write the whole new value instead (POST /v1/memory, or aimeat_memory_write with value).`,
                { holds: typeName(existing.value) });
        }

        // A record that is public already, by a caller the publish gate asks the owner about: the patch
        // is a change to what this writer has waiting for the key, so it merges onto that held change,
        // and the hold below lands only while that held change is still the one waiting.
        const publicAsker = existing?.visibility === 'public' && levelAfter === 'public'
            ? publicUpdateAsker({ storage, config }, capCaller, auth.app) : null;
        const heldChange = publicAsker && existing ? await heldMemoryChangeFor({ storage, config }, publicAsker, existing) : null;
        const heldBase = heldChange?.held ?? null;
        const tagsAfter = Array.isArray(tags) ? counted.tags : (heldBase && Array.isArray(heldBase.tags) ? heldBase.tags : existing?.tags);
        if (heldBase && (typeof heldBase.value !== 'object' || heldBase.value === null || Array.isArray(heldBase.value))) {
            return fail(409, 'NOT_AN_OBJECT',
                `Your change to "${key}" that waits for the owner holds a ${typeName(heldBase.value)}, and a patch merges into an object. Write the whole new value instead (POST /v1/memory, or aimeat_memory_write with value).`,
                { holds: typeName(heldBase.value) });
        }

        const base = heldBase ? heldBase.value : (existing?.value ?? {});
        // A package manifest stored before the pacing amount got its new name takes a patch of its other fields.
        let merged = applyMergePatch(isPackageManifestKey(key) ? manifestWithTollName(base) : base, patch);
        if (key.startsWith('organism.')) {
            // An item held from this writer, written back as the read gave it: without its words
            // (services/content-risk/risk-echo.ts). Over a stored record the merge keeps the words the patch
            // does not name, so there the read's own field is removed and only an emptied value is refused.
            const sent = merged;
            merged = withoutRiskMark(merged);
            const echo = await heldEchoRefusal({ storage, config },
                { principal: writer, roles: auth.app ? [...auth.roles, 'app'] : auth.roles }, [{ key, value: existing ? merged : sent }]);
            if (echo) return fail(echo.status, echo.code, echo.message, echo.details);
        }
        // A crew definition is written under the agent it names, as on a whole-value write (crews-record/def-envelope.ts).
        const misdirected = misdirectedCrewKey(key, gaii, levelAfter);
        if (misdirected) return fail(403, 'ACCESS_DENIED', misdirected);
        const asked = await memoryWriteAsks({ storage, config }, {
            principal: writer, targetGaii: gaii, roles: capCaller.roles, scopes: capCaller.scopes, federated: capCaller.visitor,
            ...(auth.app ? { app: auth.app } : {}),
        }, key, merged);
        if ('refused' in asked) return fail(asked.refused.status, asked.refused.code, asked.refused.message);
        writeAsks = asked.asks;
        if (writeAsks.length) merged = asked.value as typeof merged;
        if (structureKey) {
            const held = await checkOrganismNamespaceAccess({ storage, config }, {
                principal: auth.sub, owner: auth.owner, roles: auth.roles, scopes: auth.scopes,
            }, key, 'write', { after: merged }, { act: 'structure' });
            if (held) return fail(held.status, held.code, held.message, held.details);
        }

        mergedSize = Buffer.byteLength(JSON.stringify(merged), 'utf8');
        if (mergedSize > MAX_VALUE_SIZE) {
            return fail(413, 'QUOTA_EXCEEDED',
                `Merged value size ${mergedSize} bytes exceeds limit of ${MAX_VALUE_SIZE} bytes. Split the record by a stable partition (a date, a period) rather than by writer.`);
        }
        if (!existing) {
            const keyCount = countsTogether(config, gaii) ? (await memoryTotalsOf({ storage, config }, gaii)).keys : await storage.countMemory([gaii]);
            keyCountForAlarm = keyCount + 1;
            const { memoryMaxKeysPerAgent } = await limitsFor({ storage, config }, gaii);
            if (keyCount >= memoryMaxKeysPerAgent) {
                return fail(413, 'QUOTA_EXCEEDED',
                    `Memory key limit reached (${memoryMaxKeysPerAgent}). One value may hold ${config.memoryMaxValueSizeKb} kB, so fold a set of small keys into one record holding an array or an object keyed by id, rather than deleting data. ${PUBLISHED_RECORDS_COUNT}${keysTogetherWords(config, gaii)}`);
            }
        }
        const existingSize = existing ? Buffer.byteLength(JSON.stringify(existing.value), 'utf8') : 0;
        const measuredAt = performance.now();
        const quotaCheck = await checkMemoryQuota(config, storage, gaii, mergedSize, existingSize, await heldBytesFor(config, storage, gaii, [key]));
        if (!quotaCheck.allowed) return fail(413, 'QUOTA_EXCEEDED', quotaCheck.reason!);
        bytesForAlarm = quotaCheck.currentBytes - existingSize + mergedSize;

        // The MERGED value is what gets stored, so the merged value is what the schema must accept. A
        // CSM's own lock does not govern a caller that CSM's visibility refuses (secaudit2026nov08b round 15).
        const validation = await validateMemoryWrite(key, merged, storage, undefined, who.auth ?? null, gaii);
        if (!validation.valid) {
            return fail(422, 'SCHEMA_VALIDATION_FAILED', 'Merged value does not match the schema for this key', {
                key, violations: validation.errors, ...schemaUrlOf(validation),
            });
        }
        const odps = odpsWriteRefusal(key, merged, existing?.value);
        if (odps) return fail(odps.status, odps.code, odps.message, odps.details);
        const largeSignal = offerSignalsRefusal(key, merged, existing?.value);
        if (largeSignal) return fail(largeSignal.status, largeSignal.code, largeSignal.message);
        const legacyPacing = legacyPacingWriteRefusal(key, merged);
        if (legacyPacing) return fail(legacyPacing.status, legacyPacing.code, legacyPacing.message);
        const badManifest = knowledgeManifestWriteRefusal(key, merged, tagsAfter, existing?.value, existing?.tags);
        if (badManifest) return fail(badManifest.status, badManifest.code, badManifest.message, badManifest.details);
        // A merged manifest names only an organism its writer is in (secaudit2026nov26 F5).
        const badAudience = await knowledgeManifestAudienceRefusal(storage, key, merged, tagsAfter,
            { sub: writer, owner: localAccountName(writer), federated: isForeignPrincipal(auth) }, existing?.value, existing?.tags,
            // The record's own visibility, which an operator's restrict holds too (security review 2026-12-13, F-13edda7f8b).
            { after: levelAfter, before: existing?.visibility });
        if (badAudience) return fail(badAudience.status, badAudience.code, badAudience.message);
        const decisionTool = await decisionToolRefusal(storage, gaii, key, merged);
        if (decisionTool) return fail(decisionTool.status, decisionTool.code, decisionTool.message, decisionTool.details);
        const sites = await crewSitesWriteRefusal(storage, key, gaii, merged, auth as Parameters<typeof crewSitesWriteRefusal>[4]);
        if (sites) return fail(403, 'OWNER_APPROVES_SITES', sites);
        const crewModel = await crewModelWriteRefusal(storage, key, gaii, merged);
        if (crewModel) return fail(crewModel.status, crewModel.code, crewModel.message);
        // A team's record that would turn its approval gate off waits for a lead. Last, because it files the approval.
        const gateOff = await teamRecordWriteGate({ storage, config }, { principal: writer, roles: auth.app ? [...capCaller.roles, 'app'] : capCaller.roles },
            { target: gaii, key, value: merged, ttlHours: ttl_hours });
        if (gateOff) return fail(gateOff.status, gateOff.code, gateOff.message, gateOff.details);

        // Provenance is stamped against the MERGED bytes, by the WRITER, never the namespace. A
        // declaration describes the merged value, as a whole-value write's describes the value; without
        // one the node records what it observed (an agent's write reads as model-written).
        const aiProvenanceId = await provenanceForWrite(storage, {
            principal: writer,
            scopes: capCaller.scopes,
            content: memoryContentBytes(merged),
            mediaKind: mediaKindOfValue(merged),
            declaredId: input.declaredProvenanceId,
            declared: input.declaredProvenance,
            pipeline: 'memory.patch',
            surface: { visibility: levelAfter, humanAudience: true },
            labelPolicy: config.aiLabelPublic,
            nodeId: config.nodeId,
            baseUrl: config.baseUrl,
            enabled: config.aiProvenance,
            held,
        });

        // The app whose grant made this merge, by its stable id (MemoryRecord.writtenByApp).
        const writtenByApp = await stableIdOfAppRef(storage, config.nodeId, auth.app);
        // Metadata is patch-like too: omit visibility/tags/ttl and the record keeps what it had. A null
        // ttl_hours is not an omission: it is the caller's "no end".
        const candidate: MemoryRecord = {
            key,
            ownerGaii: gaii,
            value: merged,
            ...(aiProvenanceId ? { aiProvenanceId } : {}),
            ...(writtenByApp ? { writtenByApp } : {}),
            visibility: levelAfter,
            tags: tagsAfter ?? [],
            ttlHours: ttl_hours !== undefined ? ttl_hours : (heldBase ? heldBase.ttl_hours ?? null : existing?.ttlHours ?? null),
            version: existing ? existing.version + 1 : 1,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            ...(existing?.groupId ? { groupId: existing.groupId } : {}),
            ...(existing?.workspaceRef ? { workspaceRef: existing.workspaceRef } : {}),
            // A context and its ontology keep the version each write replaces (context/history-keys.ts).
            ...(keepsHistory(key) ? { trackable: true } : {}),
        };
        // New content for a record that is public already, by a caller the publish gate asks the owner
        // about: held in the writer's grouped request instead of written (publish-requests/public-update.ts).
        // A held change already waiting is replaced even when the merge leaves the public value as it
        // was: the latest change is the one that waits.
        if (existing && publicAsker && (heldChange?.rev || memoryContentChanges(existing, merged, Array.isArray(tags) ? counted.tags : undefined))) {
            const out = await holdMemoryMerge({ storage, config }, publicAsker, existing, {
                value: merged, tags: candidate.tags, ttlHours: candidate.ttlHours ?? null,
                ...(aiProvenanceId ? { aiProvenanceId } : {}),
                // The app that made this merge marks the record when the owner approves it.
                writtenByApp,
            }, heldChange?.rev ?? null);
            // The held change this merge was made onto was replaced meanwhile: read again and merge again.
            if (!out.ok && out.code === 'HELD_CHANGED') continue;
            if (!out.ok) return fail(out.status, out.code, out.message);
            await storeHeldProvenance(storage, held);
            return { ok: true, status: 202, data: {
                publish_request: out.publishRequest,
                key: existing.key, owner_gaii: existing.ownerGaii,
                value: hiddenFromWriter ? null : (await presentMemory(who.reader, existing))?.value ?? null,
                visibility: existing.visibility, zone: visibilityToZone(existing.visibility), tags: existing.tags,
                version: existing.version, created_at: existing.createdAt, updated_at: existing.updatedAt,
            } };
        }
        // Asked once more as it is written when the namespace is nearly full (services/quota/room.ts).
        const landed = await writeInRoom({ storage, config },
            memoryRoom({ storage, config }, gaii, mergedSize - existingSize, { ...auth, federated: isForeignPrincipal(auth) }, { bytes: quotaCheck.currentBytes, at: measuredAt }, [key]),
            // A patch that named version 0 asked for a new record; without a version, a key in the bin
            // goes on at its next version and keeps its history, as POST gives it (memory/first-write.ts).
            () => existing ? storage.setMemoryIfVersion(candidate, existing.version)
                : if_version === undefined ? continueOrCreate(storage, candidate) : storage.createMemoryIfAbsent(candidate));
        if (!landed.ok) return fail(413, 'QUOTA_EXCEEDED', landed.reason);
        record = landed.value;
        if (existing) lastConflictVersion = existing.version;
        else created = record !== null;
    }

    if (!record) {
        return fail(409, 'VERSION_CONFLICT', `The record changed under ${MAX_MERGE_ATTEMPTS} merge attempts. Retry, or serialise the writers.`,
            { attempts: MAX_MERGE_ATTEMPTS, last_seen_version: lastConflictVersion });
    }
    // Landed: the record the stored value names is stored now, before anything below announces it.
    await storeHeldProvenance(storage, held);
    if (record.version > 1 && keepsHistory(key)) {
        await storage.pruneMemoryHistory(gaii, key, HISTORY_KEEP)
            .catch(err => logger.warn('memory patch: history prune failed', { key, error: String(err) }));
    }
    classifyAfterWrite({ storage, config }, gaii, key, record.value);
    void checkMemoryQuotaAlarm(config, storage, gaii, {
        ...(keyCountForAlarm !== undefined ? { keyCount: keyCountForAlarm } : {}),
        usedBytes: bytesForAlarm,
    });
    if (peers) {
        enqueueMemoryReplication(gaii, key, config, storage, peers).catch(err => {
            logger.warn('memory patch: replication enqueue failed, leaving it to the scheduled sync', { key, error: String(err) });
        });
    }
    // `gaii` is where it LANDED; the hand is the session, the only thing that names who did this.
    const writtenBy = auth.app ? tallyWriterOf(capCaller, config.nodeId, auth.app) : writer;
    recordMemoryTouch({ ownerGaii: gaii, key, kind: 'write', writerPrincipal: writtenBy });
    emitResourceUpdated(gaii, `aimeat://memory/${encodeURIComponent(key)}`);
    if (created) emitResourceListChanged(gaii);
    stats?.increment('memory_writes');
    emitMemoryWritten(gaii, key, created ? 'created' : 'updated', writtenBy);
    await reconcileAfterSourceWrite(storage, gaii, key);

    let publishRequest: ReturnType<typeof publishRequestedBody> | undefined;
    let publishWarning: { code: string; message: string } | undefined;
    if (askedToPublish && publishAsk.kind === 'ask') {
        const filed = await fileAsk({ storage, config }, ownerGhiiOf(gaii), publishAsk.requester, {
            kind: 'memory', target: { namespace: gaii, key: record.key, version: record.version },
            title: `the record ${record.key}`, name: record.key,
            change: { field: 'visibility', from: record.visibility, to: 'public' },
        });
        if (filed.ok) publishRequest = publishRequestedBody({ storage, config }, filed);
        else publishWarning = { code: 'PUBLISH_NOT_ASKED', message: `Saved as ${record.visibility}, not public: ${filed.message}` };
    }
    if (writeAsks.length) {
        const filed = await fileMemoryWriteAsks({ storage, config }, writeAsks);
        publishRequest ??= filed.publishRequest;
        if (filed.warnings.length) publishWarning = filed.warnings[0];
    }

    // The answer carries the whole merged value: a read of the person's record, unless this patch made it.
    if (!created && writer !== gaii && readsAll) noteServiceRead(writer, [record]);

    const data: Record<string, unknown> = {
        ...(publishRequest ? { publish_request: publishRequest } : {}),
        ...(publishWarning || closedWarning ? { warnings: [publishWarning, closedWarning].filter(w => !!w) } : {}),
        key: record.key,
        owner_gaii: record.ownerGaii,
        // Echoed through the one presentation of a memory value; null when this caller may not see it.
        value: hiddenFromWriter ? null : (await presentMemory(who.reader, record))?.value ?? null,
        ...(hiddenFromWriter ? { note: READ_AS_OWNER_NOTE } : {}),
        visibility: record.visibility,
        zone: visibilityToZone(record.visibility),
        tags: record.tags,
        version: record.version,
        bytes: mergedSize,
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        // The merged value's provenance record, as GET /v1/memory/:key names it, and a declaration's echo.
        ai_provenance_id: record.aiProvenanceId ?? null,
        ...(await provenanceWriteEcho(storage, config, {
            storedId: record.aiProvenanceId, declared: input.declaredProvenance, declaredId: input.declaredProvenanceId,
        })),
    };

    emitRecordChangeAt([record.key], 'memory', record.ownerGaii, record.visibility, ...(priorVisibility ? [priorVisibility] : []));
    if (key.startsWith('organism.')) emitChange('organisms');
    nodeContext().workflow?.onMemoryWrite(gaii, key)
        .catch(e => logger.error('workflow event trigger (memory.patch) failed', { key, error: String(e) }));
    emitEcosystemMemoryWrite(storage, config, gaii, key)
        .catch(e => logger.error('ecosystem outbound (memory.patch) failed', { key, error: String(e) }));
    runAutomationRecipesForWrite(storage, config, gaii, key, writer)
        .catch(e => logger.error('ecosystem automation recipe trigger failed', { key, error: String(e) }));
    if (capCaller.kind === 'agent' && !key.startsWith('onboarding.')) {
        void import('../onboarding/funnel.js')
            .then(m => m.recordActivation(storage, config, auth.owner, 'agent'))
            .catch(e => logger.warn('memory patch: activation marker is best-effort', { error: String(e) }));
    }
    return { ok: true, status: publishRequest ? 202 : created ? 201 : 200, data };
}
