/**
 * @file src/services/workspace/records-publish-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Publish many records of one namespace as one operation: the batch publish route's body
 *   and ctx.workspace.publishRecords (services/extension/workspace.ts). Moved unchanged out of
 *   services/workspace/tool-ops.ts when that file reached the line ceiling, as the batch delete was
 *   (records-delete-op.ts); tool-ops.ts re-exports every name, so no importer changes.
 * @structure BATCH_PUBLISH_MAX · PublishRecordsBatchArgs · PublishRecordsBatchData · publishRecordsBatchOp()
 * @usage
 *   const r = await publishRecordsBatchOp(deps, caller, { organismId, ws, namespace, instances });
 * @version-history
 *   v1.2.0 — 2026-12-07 — The approval of a batch of draft ids names the drafts (`target`), for the
 *     approver (services/organism/approval-context.ts; wish-hyv-ksynt-pyynt-kertoo-mit-hyv-ksyt).
 *   v1.1.0 — 2026-12-06 — A batch of draft ids names only the ids that have a draft to the agent policy,
 *     asks nothing when none has, and publishes only the ids it named; the others answer NO_DRAFT
 *     (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   v1.0.0 — 2026-12-06 — Moved from services/workspace/tool-ops.ts (max-file-lines), no behaviour change.
 */
import type { MemoryRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import { canWriteNamespaceRule, readOrganismConfig } from '../organism/record-helpers.js';
import { createOrganismGate, type BatchPublishItemResult } from '../organism/gate.js';
import { checkOrganismNamespaceAccess } from '../organism/namespace-access.js';
import { agentActHold } from '../organism/agent-policy.js';
import { archivedRefusal } from './write-guards.js';
import { emitChange } from '../event-bus.js';
import { updateOrganismStructure } from '../structure/snapshot.js';
import { resolveSpaceNamespace } from './write-items.js';
import { workflowSpaceRefusal } from './workflow-space.js';
import { type AiProvenanceLevel, type AiProvenanceMethod } from '../../models/ai-provenance-schemas.js';
import { directValueProvenance, type DeclarationParser } from './direct-provenance.js';
import { logger } from '../../utils/logger.js';
import {
    refuse, denyReason, memberRoleOf, fencedOpRefusal,
    type WorkspaceOpsDeps, type WorkspaceOpsCaller, type WorkspaceOpResult,
} from './ops-caller.js';

// ── Batch operations: publish many, delete many ──
// The bodies of POST /v1/organisms/:id/workspace/records/publish and .../records/delete, which those
// routes and ctx.workspace.publishRecords / deleteRecords (services/extension/workspace.ts) run. A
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
    /** The REST route's parser for a record's own `ai_provenance` (workspace-direct-provenance.ts). */
    parseDeclaration?: DeclarationParser;
}

export interface PublishRecordsBatchData {
    published: number;
    skipped: number;
    failed: number;
    results: BatchPublishItemResult[];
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
    const heldBatch = workflowSpaceRefusal(namespace, 'publish');
    if (heldBatch) return heldBatch;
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
    // approval of one batch does not pass another (services/organism/agent-policy.ts). A batch of draft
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
        // (services/organism/approval-context.ts). A batch of direct values has no draft to describe.
        ...(!useRecords && heldIds.length ? { target: { namespace, ids: heldIds } } : {}),
    });
    if (held) return refuse(held.status, held.code, held.message, held.details);
    // A record space that names extensions takes the publish of a caller that is not a person only
    // through one of them (services/fenced-space.ts). Asked for EVERY record of the batch, a draft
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
    const early: BatchPublishItemResult[] = [];
    let ids: string[];
    let directValues: Record<string, { value: unknown; visibility?: MemoryRecord['visibility']; aiProvenanceId?: string }> | undefined;
    // Held per id: a record's provenance is stored only if that record is written.
    const heldById = new Map<string, AiProvenanceRecordRow[]>();
    const provenance = directValueProvenance(deps, caller, args);
    if (useRecords) {
        directValues = {};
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
            const visibility = r.visibility as MemoryRecord['visibility'] | undefined;
            const own = provenance.declarationOf(r, i);
            if (!own.ok) { early.push({ instance: r.id, ok: false, code: 'INVALID', violations: own.violations }); continue; }
            ids.push(r.id);
            // A later duplicate keeps the first value; publishDraftsBatch refuses the repeat.
            if (directValues[r.id]) continue;
            // The record each value carries (services/workspace/direct-provenance.ts): the sandbox's
            // node stamp, or the caller's declaration, id or default stamp. Held, never stored here, so
            // a dry run decides the refusal too and stores nothing.
            const held: AiProvenanceRecordRow[] = [];
            const stamped = await provenance.stamp(r.value, visibility, own.own, held);
            if (!stamped.ok) return refuse(403, 'SCOPE_DENIED', stamped.message);
            const aiProvenanceId = stamped.id;
            heldById.set(r.id, held);
            directValues[r.id] = { value: r.value, visibility, ...(aiProvenanceId ? { aiProvenanceId } : {}) };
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

    const expMap = args.expectedVersions && typeof args.expectedVersions === 'object' ? args.expectedVersions : undefined;
    const { results: decided, refusal } = ids.length
        ? await H.publishDraftsBatch(organismId, ws, namespace, ids, publisher, expMap, directValues, { createOnly: args.createOnly === true, dryRun: args.dryRun === true })
        : { results: [] as BatchPublishItemResult[], refusal: undefined };
    // The whole batch is one namespace, so a space the manifest does not declare refuses all of it.
    if (refusal) return refusal;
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
