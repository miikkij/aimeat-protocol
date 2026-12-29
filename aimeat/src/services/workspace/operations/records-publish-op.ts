/**
 * @file src/services/workspace/operations/records-publish-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publish many records of one namespace as one operation: the batch publish route's body
 *   and ctx.workspace.publishRecords (services/extension/internal/workspace.ts). Moved unchanged out of
 *   services/workspace/tool-ops.ts when that file reached the line ceiling, as the batch delete was
 *   (records-delete-op.ts); tool-ops.ts re-exports every name, so no importer changes.
 * @structure BATCH_PUBLISH_MAX · PublishRecordsBatchArgs · PublishRecordResult · PublishRecordsBatchData ·
 *   publishRecordsBatchOp() · directValueLevel() · filePublishAsk() · directValueCeilings()
 * @usage
 *   const r = await publishRecordsBatchOp(deps, caller, { organismId, ws, namespace, instances });
 * @version-history
 *   2026-12-29 — A direct value is kept under any id: `constructor` found the property every object has, and
 *     the value was lost.
 *   2026-12-26 — The room of a publish is asked with its keys (services/quota/room.ts; change-prover).
 *   2026-12-23 — `fromOutside`, for the values an incoming webhook sends (security review portion 41).
 *   2026-12-23 — A direct value that is a held item sent back without its words fails alone with
 *     CONTENT_HELD, and the read's `_contentRisk` is not stored (security review portion 41).
 *   2026-12-22 — The room of direct values is held while they are written (services/quota/room.ts).
 *   2026-12-13 — A direct value's level meets the rules every other memory write applies: a node that
 *     shows content to signed-in accounts only stores public as members, a content label's audience cap
 *     fails that record alone, and a caller the node's publish gate asks about (an agent without
 *     publish:public) stores the record at the level it had and files the owner's one-press request
 *     (security audit 2026-12-13, F-755a6afc2b). The direct values meet the memory ceilings (value size,
 *     key count, byte budget) of whoever holds the keys, before anything is written (C2). The workflow
 *     space is refused by each record's key, so a dotted id cannot reach it (F-ea534ebb98).
 *   v1.2.0 — 2026-12-07 — The approval of a batch of draft ids names the drafts (`target`), for the
 *     approver (services/organism/operations/approval-context.ts; wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v1.1.0 — 2026-12-06 — A batch of draft ids names only the ids that have a draft to the agent policy,
 *     asks nothing when none has, and publishes only the ids it named; the others answer NO_DRAFT
 *     (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   v1.0.0 — 2026-12-06 — Moved from services/workspace/tool-ops.ts (max-file-lines), no behaviour change.
 */
import type { MemoryRecord, AiProvenanceRecordRow } from '../../../storage/interface.js';
import { canWriteNamespaceRule, readOrganismConfig } from '../../place/record-helpers.js';
import { createOrganismGate, type BatchPublishItemResult } from './gate.js';
import { checkOrganismNamespaceAccess } from '../../place/namespace-access.js';
import { agentActHold } from '../../place/agent-policy.js';
import { archivedRefusal } from './write-guards.js';
import { emitChange } from '../../event-bus.js';
import { updateOrganismStructure } from '../../structure/snapshot.js';
import { resolveSpaceNamespace } from '../write-items.js';
import { readPublishSpace } from '../../place/undeclared-space.js';
import { workflowSpaceRefusal, workflowKeyRefusal } from '../../place/workflow-space.js';
import { findWorkspaceRecord } from '../../place/find-record.js';
import { closedNodeLevel } from '../../closed-node-level.js';
import { isRaiseToPublic } from '../../publishing/publish-gate.js';
import { memoryCapRefusal, memoryWriterAsk, fileMemoryPublishRequest } from '../../memory-gate/publish-gate.js';
import type { PublishAsk } from '../../publish-requests/ask.js';
import { memoryCeilings, type PlannedWrite } from '../../memory/ceilings.js';
import { memoryRoom, reserveRoom } from '../../quota/room.js';
import { memoryTarget } from '../../classification/label-rows.js';
import { heldEchoRefusal, withoutRiskMark } from '../../content-risk/risk-echo.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { type AiProvenanceLevel, type AiProvenanceMethod } from '../../../models/ai-provenance-schemas.js';
import { directValueProvenance, type DeclarationParser } from '../internal/direct-provenance.js';
import { logger } from '../../../utils/logger.js';
import {
  denyReason, memberRoleOf, fencedOpRefusal, type WorkspaceOpsDeps, type WorkspaceOpsCaller,
  type WorkspaceOpResult,
} from '../ops-caller.js';
import { refuse, type WorkspaceOpRefusal } from '../../place/op-refusal.js';

// ── Batch operations: publish many, delete many ──
// The bodies of POST /v1/organisms/:id/workspace/records/publish and .../records/delete, which those
// routes and ctx.workspace.publishRecords / deleteRecords (services/extension/internal/workspace.ts) run. A
// refusal here refuses the WHOLE batch; a record that fails on its own (schema, create-only,
// version, repeated id) fails alone and is named in `results`, and the others are published.

/** At most this many records per publish call. */
export const BATCH_PUBLISH_MAX = 1000;

const VISIBILITIES = new Set(['private', 'owner', 'group', 'members', 'public', 'workspace']);

const rootOf = (organismId: string, ws: string | undefined) => ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`;

export interface PublishRecordsBatchArgs {
    organismId: string;
    /** The workspace; absent means the organism's own records (the route has always allowed that). */
    ws?: string;
    namespace: string;
    /** Direct values: publish these, no draft is read or consumed. */
    records?: unknown[];
    /** Draft ids: publish each record's existing draft. Ignored when `records` is given. */
    instances?: unknown[];
    /** id → the version the caller read. 0 means the record must not exist yet; null names nothing. */
    expectedVersions?: Record<string, number | null>;
    /** Refuse an id that already has a published version. */
    createOnly?: boolean;
    /** Decide every record and write nothing. */
    dryRun?: boolean;
    /**
     * The node's own statement for each direct value, made when a SCRIPT produced the bytes (the
     * extension sandbox). Absent on the REST route, which writes what the caller sent as before.
     */
    nodeStamp?: { pipeline: string; level?: AiProvenanceLevel; method?: AiProvenanceMethod };
    /**
     * The values came from outside (an incoming webhook), and the caller is only the account they are
     * published under: their content risk marks are made at the intake point. Never from a request.
     */
    fromOutside?: boolean;
    /** The REST route's parser for a record's own `ai_provenance` (workspace-direct-provenance.ts). */
    parseDeclaration?: DeclarationParser;
}

/** One record's verdict: the store's, and what the level rules decided for a direct value. */
export type PublishRecordResult = Omit<BatchPublishItemResult, 'code'> & {
    code?: BatchPublishItemResult['code'] | 'LABEL_CAPS_AUDIENCE' | 'PUBLISH_NOT_ALLOWED' | 'CONTENT_HELD';
    /** The level the record is stored at, when the rules stored it narrower than the level sent. */
    stored_visibility?: string;
    /** The owner's one-press request to make the record public (services/publish-requests/). */
    publish_request?: unknown;
    /** Why the level was narrowed, or why no request was filed. */
    warning?: { code: string; message: string };
};

export interface PublishRecordsBatchData {
    published: number;
    skipped: number;
    failed: number;
    results: PublishRecordResult[];
    dry_run?: true;
}

/**
 * Publish many records of one namespace as one operation: the batch route's body, behind the same
 * checks in the same order (input, membership, the meta.* role, archive, the publish review gate),
 * then publishDraftsBatch's one bulk write and one decision-log entry.
 */
export async function publishRecordsBatchOp(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, args: PublishRecordsBatchArgs,
): Promise<WorkspaceOpResult<PublishRecordsBatchData>> {
    const { storage, config } = deps;
    const { organismId, ws } = args;
    const useRecords = Array.isArray(args.records) && args.records.length > 0;
    const list: unknown[] = useRecords ? args.records! : (Array.isArray(args.instances) ? args.instances : []);
    if (typeof args.namespace !== 'string' || !args.namespace || list.length === 0) {
        return refuse(400, 'INVALID_INPUT', 'namespace (string) and instances[] or records[] (non-empty) are required');
    }
    // A space's name is taken as well as its namespace, before the role check and the fence read it.
    const namespace = await resolveSpaceNamespace(storage, organismId, ws, args.namespace);
    if (list.length > BATCH_PUBLISH_MAX) {
        return refuse(400, 'INVALID_INPUT', `At most ${BATCH_PUBLISH_MAX} records per request; this one has ${list.length}. Send the rest in a second call.`);
    }
    const deny = await denyReason(storage, caller, organismId); if (deny) return deny;
    // A workspace workflow's record is published through the workflow service. Asked with each
    // record's key, so an id with dots under a namespace above the workflow space is held too.
    const heldSpace = workflowSpaceRefusal(namespace, 'publish');
    if (heldSpace) return heldSpace;
    for (const x of list) {
        const id = typeof x === 'string' ? x : (x as { id?: unknown } | null)?.id;
        const heldBatch = typeof id === 'string' && id ? workflowKeyRefusal(`${rootOf(organismId, ws)}.${namespace}.${id}`, 'publish', id) : null;
        if (heldBatch) return heldBatch;
    }
    const role = await memberRoleOf(storage, caller, organismId);
    if (!role || !canWriteNamespaceRule(role, namespace)) {
        return refuse(403, 'ACCESS_DENIED', 'Only an admin or whoever created this space can publish here. Ask one of them, or publish somewhere you own.');
    }
    const archived = await archivedRefusal(storage, `${rootOf(organismId, ws)}.`);
    if (archived) return refuse(409, 'ARCHIVED', archived);
    // Direct values are a WRITE of new bytes, so they get the rule every draft write gets: an agent or
    // app token of a member who did not create the workspace needs the creator's contributor grant.
    // The route skipped this until 2026-10-06, so a token without the grant could publish a batch
    // where it could not write one draft. A draft publish (instances) in a workspace asks the same
    // test with the draft's key, as the single publish does: publishing consumes another member's
    // draft, so a viewer or a member with no grant may not (secaudit2026oct22).
    // The rule depends on the workspace and the namespace, never on the instance, so one record's key
    // decides it for the whole batch.
    const firstId = useRecords ? (list.find(r => typeof (r as { id?: unknown } | null)?.id === 'string') as { id: string } | undefined)?.id : undefined;
    const firstDraft = !useRecords && ws ? list.find((x): x is string => typeof x === 'string' && !!x) : undefined;
    const accessKey = firstId ? `${rootOf(organismId, ws)}.${namespace}.${firstId}`
        : firstDraft ? `${rootOf(organismId, ws)}.${namespace}.${firstDraft}.draft` : undefined;
    if (accessKey) {
        const access = await checkOrganismNamespaceAccess({ storage, config },
            { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes, extension: caller.extension },
            accessKey, 'write');
        if (access) return refuse(access.status, access.code, access.message, access.details);
    }
    // The agent policy holds the batch as one publish, with every record it names in the ask, so an
    // approval of one batch does not pass another (services/place/agent-policy.ts). A batch of draft
    // ids names only the ids that have a draft, and with none it asks nothing: each id answers NO_DRAFT
    // below, and an id the policy was not asked about is never published.
    const H = createOrganismGate(config, storage);
    const named = list.map(r => (typeof r === 'string' ? r : (r as { id?: unknown } | null)?.id)).filter((x): x is string => typeof x === 'string').sort();
    const drafted = useRecords ? null : await H.draftedInstances(organismId, ws, namespace, named);
    const heldIds = drafted ? named.filter(x => drafted.has(x)) : named;
    const count = drafted ? heldIds.length : list.length;
    const held = count === 0 ? null : await agentActHold({ storage, config }, { principal: caller.principal, roles: caller.roles, extension: caller.extension }, {
        orgId: organismId, wsId: ws ?? null, act: 'publish', parts: { namespace, ids: heldIds, records: useRecords ? list : null },
        summary: `publish ${count} record${count === 1 ? '' : 's'} in ${namespace}${heldIds.length ? `, first ${heldIds[0]}` : ''}`,
        // The drafts a batch of ids publishes, for the approval inbox to describe them to the approver
        // (services/organism/operations/approval-context.ts). A batch of direct values has no draft to describe.
        ...(!useRecords && heldIds.length ? { target: { namespace, ids: heldIds } } : {}),
    });
    if (held) return refuse(held.status, held.code, held.message, held.details);
    // A record space that names extensions takes the publish of a caller that is not a person only
    // through one of them (services/place/fenced-space.ts). Asked for EVERY record of the batch, a draft
    // id as much as a direct value: the access check above reads one key of a batch of direct values
    // and none of a batch of draft ids.
    if (ws) {
        const keys = list.map(r => (useRecords ? (r as { id?: unknown } | null)?.id : r))
            .filter((x): x is string => typeof x === 'string' && !!x).map(x => `${rootOf(organismId, ws)}.${namespace}.${x}`);
        const fenced = await fencedOpRefusal(deps, caller, organismId, ws, { keys });
        if (fenced) return fenced;
    }
    // The publish review gate is one approval per record (POST /v1/organisms/:id/publish files it on
    // the record's draft). A batch of direct values has no drafts to approve, so it is refused whole,
    // and the refusal says what does work.
    const cfg = await readOrganismConfig(storage, organismId);
    if ((cfg as { gates?: { publish?: { enabled?: boolean } } } | null)?.gates?.publish?.enabled === true) {
        return refuse(409, 'GATE_ENABLED',
            'This organism reviews every publish (the publish gate is on), and a batch cannot wait for review. '
            + 'Write the records as drafts (POST /v1/organisms/:id/workspace/drafts with items[], or ctx.workspace.write) '
            + 'so a reviewer publishes them, or ask an organism admin to turn the publish gate off for the import.');
    }

    const publisher = caller.principal;
    const early: PublishRecordResult[] = [];
    let ids: string[];
    let directValues: Record<string, { value: unknown; visibility?: MemoryRecord['visibility']; aiProvenanceId?: string }> | undefined;
    // Held per id: a record's provenance is stored only if that record is written.
    const heldById = new Map<string, AiProvenanceRecordRow[]>();
    // Per id: what the level rules decided for a direct value whose level was sent (directValueLevel).
    const levelById = new Map<string, StoredLevel>();
    const provenance = directValueProvenance(deps, caller, args);
    if (useRecords) {
        // No prototype: an id is the caller's text, and `constructor` or `__proto__` must name only its own value.
        directValues = Object.create(null) as Record<string, { value: unknown; visibility?: MemoryRecord['visibility']; aiProvenanceId?: string }>;
        ids = [];
        for (let i = 0; i < list.length; i++) {
            const r = list[i] as { id?: unknown; value?: unknown; visibility?: unknown; ai_provenance?: unknown; ai_provenance_id?: unknown } | null;
            if (!r || typeof r.id !== 'string' || !r.id) {
                early.push({ instance: `#${i}`, ok: false, code: 'INVALID', violations: [{ message: `records[${i}] has no id (a non-empty string)`, path: `/records/${i}/id` }] });
                continue;
            }
            if (r.visibility !== undefined && (typeof r.visibility !== 'string' || !VISIBILITIES.has(r.visibility))) {
                early.push({ instance: r.id, ok: false, code: 'INVALID', violations: [{ message: `visibility must be one of ${[...VISIBILITIES].join(', ')}`, path: `/records/${i}/visibility` }] });
                continue;
            }
            const asked = r.visibility as MemoryRecord['visibility'] | undefined;
            // An item held from this caller, sent back without its words, fails alone (content-risk/risk-echo.ts).
            const echo = await heldEchoRefusal(deps, caller, [{ key: `${rootOf(organismId, ws)}.${namespace}.${r.id}.latest`, value: r.value }]);
            if (echo) { early.push({ instance: r.id, ok: false, code: echo.code, violations: [{ message: echo.message, path: `/records/${i}/value` }] }); continue; }
            const own = provenance.declarationOf(r, i);
            if (!own.ok) { early.push({ instance: r.id, ok: false, code: 'INVALID', violations: own.violations }); continue; }
            // A later duplicate keeps the first value; publishDraftsBatch refuses the repeat.
            if (directValues[r.id]) { ids.push(r.id); continue; }
            // The level the record may be stored at, by the rules every memory write asks. A record
            // the rules refuse fails alone, and the others publish.
            const level = asked === undefined ? null
                : await directValueLevel(deps, caller, `${rootOf(organismId, ws)}.${namespace}.${r.id}.latest`, asked);
            if (level?.kind === 'fail') {
                early.push({ instance: r.id, ok: false, code: level.code, violations: [{ message: level.message, path: `/records/${i}/visibility` }] });
                continue;
            }
            if (level) levelById.set(r.id, level);
            const visibility = level ? level.visibility : asked;
            ids.push(r.id);
            // The record each value carries (services/workspace/internal/direct-provenance.ts): the sandbox's
            // node stamp, or the caller's declaration, id or default stamp. Held, never stored here, so
            // a dry run decides the refusal too and stores nothing.
            const held: AiProvenanceRecordRow[] = [];
            const value = withoutRiskMark(r.value);
            const stamped = await provenance.stamp(value, visibility, own.own, held);
            if (!stamped.ok) return refuse(403, 'SCOPE_DENIED', stamped.message);
            const aiProvenanceId = stamped.id;
            heldById.set(r.id, held);
            directValues[r.id] = { value, visibility, ...(aiProvenanceId ? { aiProvenanceId } : {}) };
        }
    } else {
        // Only the ids the agent policy was asked about are published; any other answers NO_DRAFT.
        ids = [];
        const told = new Set<string>();
        for (const x of list) {
            if (typeof x !== 'string' || !x) continue;
            if (!drafted || drafted.has(x)) ids.push(x);
            else if (!told.has(x)) { told.add(x); early.push({ instance: x, ok: false, code: 'NO_DRAFT' }); }
        }
    }

    // Direct values are new bytes that were never a draft, so the draft write's memory ceilings were
    // never asked of them: asked here, of whoever will hold the keys, before anything is written.
    // The room they take is held until they are written (services/quota/room.ts).
    const taken: Array<() => Promise<void>> = [];
    const release = async (): Promise<void> => { for (const r of taken.splice(0)) await r(); };
    if (directValues && ids.length) {
        const over = await directValueCeilings(deps, caller, { organismId, ws, namespace }, directValues, args.dryRun ? null : taken).catch(async (err: unknown) => { await release(); throw err; });
        if (over) { await release(); return over; }
    }
    const expMap = args.expectedVersions && typeof args.expectedVersions === 'object' ? args.expectedVersions : undefined;
    const { results: stored, refusal } = ids.length
        ? await H.publishDraftsBatch(organismId, ws, namespace, ids, publisher, expMap, directValues, { createOnly: args.createOnly === true, dryRun: args.dryRun === true, fromOutside: args.fromOutside === true }).finally(release)
        : { results: [] as BatchPublishItemResult[], refusal: undefined };
    // The whole batch is one namespace, so a space the manifest does not declare refuses all of it.
    if (refusal) return refusal;
    // What the level rules decided, on each record that was decided with it.
    const decided: PublishRecordResult[] = stored.map(r => {
        const level = r.ok && r.code !== 'DUPLICATE_ID' ? levelById.get(r.instance) : undefined;
        if (!level || level.visibility === level.asked) return r;
        return { ...r, stored_visibility: level.visibility, ...(level.warning ? { warning: level.warning } : {}) };
    });
    // A record that waits for the owner to be made public: the request is filed after the write, so
    // it names the version the owner is asked about, as POST /v1/memory files it.
    if (!args.dryRun) for (const r of decided) {
        const level = levelById.get(r.instance);
        if (!r.ok || r.skipped || !level?.ask) continue;
        const filed = await filePublishAsk(deps, caller, `${rootOf(organismId, ws)}.${namespace}.${r.instance}.latest`, level.ask);
        if (filed.publish_request) r.publish_request = filed.publish_request;
        if (filed.warning) r.warning = filed.warning;
    }
    const results = [...early, ...decided];
    const published = decided.filter(r => r.ok && !r.skipped);
    const data: PublishRecordsBatchData = {
        published: published.length,
        skipped: results.filter(r => r.ok && r.skipped).length,
        failed: results.filter(r => !r.ok).length,
        results,
    };
    if (args.dryRun) return { ok: true, data: { ...data, dry_run: true } };

    for (const r of published) {
        const held = heldById.get(r.instance);
        if (held) for (const row of held.splice(0)) await storage.createAiProvenance(row);
    }
    if (published.length > 0) {
        await H.writeDecision(organismId, publisher, `published ${published.length} record(s) in ${namespace}`, published.map(r => `${namespace}.${r.instance}`));
        emitChange('organisms');
        void updateOrganismStructure(storage, config, organismId, { event: 'content published (batch)', actor: publisher })
            .catch(err => { logger.warn('publishRecordsBatchOp: timeline best-effort', { error: String(err) }); });
    }
    return { ok: true, data };
}

/** The level a direct value is stored at, and the owner's question it waits on, if any. */
interface StoredLevel {
    kind: 'store';
    asked: MemoryRecord['visibility'];
    visibility: MemoryRecord['visibility'];
    warning?: { code: string; message: string };
    ask?: Extract<PublishAsk, { kind: 'ask' }>;
}

/**
 * The level one direct value may be stored at, asked in the order POST /v1/memory asks it
 * (services/memory/write.ts): the closed node, the content label's audience cap, then the node's
 * publish gate. Until 2026-12-13 a direct value was stored at whatever level it named, so an agent the
 * node asks the owner about made a workspace record public with no request (F-755a6afc2b).
 *
 * The gate is 'off' on a node that has not turned it on, and then a raise to public is allowed as
 * before. A caller the gate asks about (an agent without publish:public, an app grant where the gate
 * covers apps) keeps the level the record had, private for a new one, and the owner is sent the
 * one-press request after the write. A visitor from another node and the anonymous identity have no
 * owner here to ask, and the record fails alone, as the memory write refuses it.
 */
async function directValueLevel(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, latestKey: string, asked: MemoryRecord['visibility'],
): Promise<StoredLevel | { kind: 'fail'; code: 'LABEL_CAPS_AUDIENCE' | 'PUBLISH_NOT_ALLOWED'; message: string }> {
    const ctx = { storage: deps.storage, config: deps.config };
    const existing = await findWorkspaceRecord(deps.storage, latestKey);
    // The record lands under the holder of its published copy, or the publisher's account for a new one
    // (services/workspace/operations/gate.ts publishDraftsBatch), and the label read is that record's.
    const holder = existing ? ownerGhiiOf(existing.ownerGaii) : caller.ownerGhii;
    // A node that shows its content to its signed-in accounts only stores public at 'members'.
    const closed = closedNodeLevel(deps.config, asked, 'members' as const, { from: existing?.visibility });
    const level = closed.level;
    const warning = closed.warning ? { code: closed.warning.code, message: closed.warning.message } : undefined;
    const capped = await memoryCapRefusal(ctx, { principal: caller.principal, roles: caller.roles },
        [memoryTarget(holder, latestKey)], level, existing?.visibility, 'workspace batch publish');
    if (capped) return { kind: 'fail', code: 'LABEL_CAPS_AUDIENCE', message: `${capped.message} Nothing was written for this record.` };
    if (isRaiseToPublic(existing?.visibility, level)) {
        const ask = memoryWriterAsk(ctx, { principal: caller.principal, targetGaii: caller.ownerGhii, roles: caller.roles, scopes: caller.scopes ?? [] });
        if (ask.kind === 'refused') return { kind: 'fail', code: 'PUBLISH_NOT_ALLOWED', message: ask.message };
        if (ask.kind === 'ask') {
            const kept = existing?.visibility ?? 'private';
            return {
                kind: 'store', asked, visibility: kept, ask,
                warning: { code: 'PUBLISH_NEEDS_APPROVAL', message: `Stored as ${kept}. Making it public needs the owner's approval, or the "publish:public" permission for this caller; the owner is sent a request to approve.` },
            };
        }
    }
    return { kind: 'store', asked, visibility: level, ...(warning ? { warning } : {}) };
}

/**
 * File the owner's request to make a published record public, once it is stored at the level it had.
 * Filed only when the record is held by the caller's own account: the request goes to the record's
 * holder, and another member is not asked about a write they did not make.
 */
async function filePublishAsk(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, latestKey: string, ask: Extract<PublishAsk, { kind: 'ask' }>,
): Promise<Pick<PublishRecordResult, 'publish_request' | 'warning'>> {
    const rec = await findWorkspaceRecord(deps.storage, latestKey);
    if (!rec) return {};
    if (ownerGhiiOf(rec.ownerGaii) !== caller.ownerGhii) {
        return { warning: { code: 'PUBLISH_NOT_ASKED', message: `Stored as ${rec.visibility}, not public: the record is held by another member, who makes it public.` } };
    }
    const filed = await fileMemoryPublishRequest({ storage: deps.storage, config: deps.config }, ask.requester, rec);
    return filed.ok ? { publish_request: filed.publishRequest } : { warning: filed.warning };
}

/**
 * The memory ceilings (services/memory/ceilings.ts) for a batch of direct values: the value size, the
 * key count and the byte budget of each identity that will hold a key. A `.latest` lands under the
 * holder of the published copy, or the publisher's account for a new record; a `.version.N` under the
 * publisher, in a space that keeps history. A value equal to the published one writes nothing and is
 * not counted. Refuses the whole batch with the 413 a draft write answers, naming the record.
 */
async function directValueCeilings(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller,
    at: { organismId: string; ws: string | undefined; namespace: string },
    directValues: Record<string, { value: unknown }>,
    /** Takes the release of the room each holder's records were given; the caller calls them all. Null for a dry run, which takes none. */
    taken: Array<() => Promise<void>> | null,
): Promise<WorkspaceOpRefusal | null> {
    const { storage, config } = deps;
    const { ot, refusal } = await readPublishSpace(storage, at.organismId, at.ws, at.namespace, { nodeId: config.nodeId });
    // An undeclared space is refused whole by the publish itself, with its own answer.
    if (refusal) return null;
    const versioned = ot?.versioned !== false;
    const nsPrefix = `${rootOf(at.organismId, at.ws)}.${at.namespace}.`;
    const { items } = await storage.listAllMemory({ prefix: nsPrefix, limit: 100000, excludeVersionRows: true });
    const latestOf = new Map<string, MemoryRecord>();
    for (const r of items) if (r.key.endsWith('.latest')) latestOf.set(r.key, r);
    type CeilingSet = { planned: PlannedWrite[]; ids: string[]; known: Map<string, MemoryRecord | null> };
    const sets = new Map<string, CeilingSet>();
    const add = (target: string, id: string, key: string, value: unknown, known?: MemoryRecord | null) => {
        const set: CeilingSet = sets.get(target) ?? { planned: [], ids: [], known: new Map() };
        set.planned.push({ key, value });
        set.ids.push(id);
        if (known !== undefined) set.known.set(key, known);
        sets.set(target, set);
    };
    for (const [id, dv] of Object.entries(directValues)) {
        const latestKey = `${nsPrefix}${id}.latest`;
        const existing = latestOf.get(latestKey);
        if (existing && JSON.stringify(existing.value) === JSON.stringify(dv.value)) continue;
        const holder = existing ? ownerGhiiOf(existing.ownerGaii) : caller.ownerGhii;
        add(holder, id, latestKey, dv.value, existing && existing.ownerGaii === holder ? existing : undefined);
        // A new history row: its number is not known yet, and no row of that key exists.
        if (versioned) add(caller.principal, id, `${nsPrefix}${id}.version.next`, dv.value, null);
    }
    for (const [target, set] of sets) {
        const out = await memoryCeilings({ storage, config }, target, set.planned, set.known);
        if (!out.ok) {
            const at2 = out.refusal.index !== undefined ? `Record "${set.ids[out.refusal.index]}": ` : '';
            return refuse(out.refusal.status, out.refusal.code, `${at2}${out.refusal.message} Nothing was written.`);
        }
        if (!taken) continue;
        const room = await reserveRoom({ storage, config }, memoryRoom({ storage, config }, target, out.measured.addedBytes, ownerGhiiOf(target) === caller.ownerGhii ? caller : null, undefined, set.planned.map(p => p.key)));
        if (!room.ok) return refuse(413, 'QUOTA_EXCEEDED', `${room.reason} Nothing was written.`);
        taken.push(room.release);
    }
    return null;
}
