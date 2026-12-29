/**
 * @file src/services/workspace/records-delete-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Remove many records of one namespace as one operation: the batch delete route's body
 *   and ctx.workspace.deleteRecords (services/extension/internal/workspace.ts). Moved unchanged out of
 *   services/workspace/tool-ops.ts when that file reached the line ceiling; it re-exports every name,
 *   so no importer changes.
 * @structure BATCH_DELETE_MAX · DeleteRecordsBatchArgs · DeleteRecordsBatchData · deleteRecordsBatchOp() ·
 *   binnedByThis() · afterRecordsGone() · afterDocumentKeyGone() · afterDocumentKeyBack()
 * @usage
 *   const r = await deleteRecordsBatchOp(deps, caller, { organismId, ws, namespace, ids });
 *   await afterRecordsGone(deps, caller.principalView, { orgId, ws, namespace, ids: [id] });
 * @version-history
 *   2026-12-29 — A batch delete by an agent tells the owner when it removed records the agent may not read
 *     (classification/unread-delete.ts).
 *   2026-12-16 — afterDocumentKeyBack(): a document copy restored from the bin goes back into its
 *     section at the place its delete took it out of; the fingerprint is made again by the next
 *     inspection (wish-a-restored-workspace-document-returns-to-its-place-in-its-se).
 *   2026-12-16 — afterDocumentKeyGone(): DELETE /v1/memory/:key and aimeat_memory_delete on a workspace
 *     document's copy run afterRecordsGone as the batch delete does; they left the shared fingerprint and
 *     the section filing behind (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 *   2026-12-13 — afterRecordsGone(): what a record's delete takes with it, one function for this batch and
 *     aimeat_workspace_object_delete: the document's shared fingerprint and content risk marks once no
 *     published copy is left, and its id in the space's section index. The batch delete left all three
 *     (coherence review 2026-12-13, C7). The workflow space is refused by each record's key, so a dotted
 *     ws or id cannot reach it (F-ea534ebb98). A key outside any workspace asks the organism namespace
 *     rule too, as DELETE /v1/memory/:key asks it (F-66d82399a6).
 *   2026-12-11 — A deleted published copy names its key in the workspace event, so a stream that
 *     follows the workspace's public share hears that a record it could read is gone.
 *   2026-12-06 — An organism owner or admin, or the workspace's creator, also removes the copies the
 *     organism holds itself, which belong to no member (services/workspace/place-held.ts).
 *   2026-12-06 — The namespace's keys are read before the team approval gate, which asks only about the
 *     ids that have rows to delete and nothing when none has (wish-a-publish-with-no-draft-is-refused-before-the-node-files-an-).
 *   2026-12-05 — A workspace workflow's record is refused here and named to the workflow route (workflow-space.ts): deleted here, its installed copy kept running.
 *   2026-11-15 — The workspace write rule (checkOrganismNamespaceAccess, 'write') is asked once per
 *     workspace the keys lie in, as aimeat_workspace_object_delete and DELETE /v1/memory/:key ask it:
 *     a member without the contributor role is refused with CONSENT_REQUIRED (E2E audit M073).
 *   2026-11-15 — The team approval gate (services/team-record/action-gate.ts, T7): an AI's delete in a team waits for a lead.
 *   2026-11-04 — No value scan or per-key delete for a storage without listMemoryKeysByPrefix or
 *     bulkBinMemory: both are required on Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.2.0 — 2026-10-27 — The fenced-space rule is asked for the workspace the keys lie in, also when
 *     the body names no ws or a dotted one (secaudit2026oct26, mcp-workspace:delete-fence-ws-from-input).
 *   v1.1.0 — 2026-10-18 — A delete tells the workspace's live domain (services/event-bus.ts
 *     emitWorkspaceChange), so an open page of that workspace re-reads.
 *   v1.0.0 — 2026-10-16 — Moved from services/workspace-tool-ops.ts (max-file-lines), no behaviour change.
 */
import { checkDeleteGuard } from '../place/write-guards.js';
import { workflowSpaceRefusal, workflowKeyRefusal } from '../place/workflow-space.js';
import { dropDeletedDocumentMarks } from './write.js';
import { unfileDeletedDocument, refileRestoredDocument } from './member-changes.js';
import { resolveDocumentSpace, isRefusal, type ChangeCaller } from './operations/change-core.js';
import { isSameOwner } from '../../utils/gaii.js';
import { emitChange, emitWorkspaceChange, workspaceOfKey } from '../event-bus.js';
import { updateOrganismStructure } from '../structure/snapshot.js';
import { logger } from '../../utils/logger.js';
import { teamDeleteGate } from '../team-record/action-gate.js';
import { readerForCaller } from '../classification/reader.js';
import { recordItem, removedOf, unreadBy, tellOwnerOfUnreadDelete, type UnreadItem } from '../classification/unread-delete.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';
import { isOrganismNamespace } from '../place/own-namespace.js';
import { managesPlaceHeld } from './place-held.js';
import { readWorkspaceManifest } from '../place/meta-read.js';
import { instanceFromKey } from '../place/record-key.js';
import { workspaceDocCopyOfKey } from '../place/shared-profile-key.js';
import {
  denyReason, fencedOpRefusal, type WorkspaceOpsDeps, type WorkspaceOpsCaller, type WorkspaceOpResult,
} from './ops-caller.js';
import { refuse } from '../place/op-refusal.js';

/** At most this many ids per delete call. */
export const BATCH_DELETE_MAX = 2000;

const rootOf = (organismId: string, ws: string | undefined) => ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`;

export interface DeleteRecordsBatchArgs {
    organismId: string; ws?: string; namespace: string; ids: unknown[];
    /** Set by the workflow service on its own delete of a workflow record (workflow-space.ts). No route or tool sets it. */
    viaWorkflows?: true;
}

export interface DeleteRecordsBatchData {
    deleted: Array<{ id: string; keys: number }>;
    failed: Array<{ id: string; reason: string }>;
    rows_removed: number;
}

/**
 * Remove many records of one namespace as one operation: each record's family (bare, .draft,
 * .latest, .version.N) that the CALLER's own identity family owns goes into the deleted-memory bin in
 * one batch, restorable with aimeat_memory_restore for the node's grace period, as the single delete
 * aimeat_workspace_object_delete does. A member never removes another member's rows. An append-only
 * (create_only) namespace refuses the whole batch.
 */
export async function deleteRecordsBatchOp(
    deps: WorkspaceOpsDeps, caller: WorkspaceOpsCaller, args: DeleteRecordsBatchArgs,
): Promise<WorkspaceOpResult<DeleteRecordsBatchData>> {
    const { storage, config } = deps;
    const { organismId, ws, namespace } = args;
    if (typeof namespace !== 'string' || !namespace || !Array.isArray(args.ids) || args.ids.length === 0) {
        return refuse(400, 'INVALID_INPUT', 'namespace (string) and ids (non-empty array) are required');
    }
    if (args.ids.length > BATCH_DELETE_MAX) {
        return refuse(400, 'INVALID_INPUT', `At most ${BATCH_DELETE_MAX} ids per request`);
    }
    const deny = await denyReason(storage, caller, organismId); if (deny) return deny;
    // A workspace workflow's record goes with its running copy, through the workflow service.
    const heldWorkflow = args.viaWorkflows ? null : workflowSpaceRefusal(namespace, 'delete');
    if (heldWorkflow) return heldWorkflow;

    const root = rootOf(organismId, ws);
    const callerId = caller.principal;
    const ids = args.ids.filter((x: unknown): x is string => typeof x === 'string' && !!x);
    if (ids.length === 0) return refuse(400, 'INVALID_INPUT', 'ids must hold at least one non-empty string');
    // The same, asked with each record's key: a ws or an id with dots builds a key in the workflow
    // space under another namespace string.
    if (!args.viaWorkflows) for (const x of ids) {
        const held = workflowKeyRefusal(`${root}.${namespace}.${x}`, 'delete', x);
        if (held) return held;
    }

    // A record space that names extensions takes a delete from a caller that is not a person only
    // through one of them (services/place/fenced-space.ts). The family a caller owns includes the rows
    // under its owner's name (isSameOwner below), so an agent removed the published copy of a
    // record the app's tool had written.
    // The workspace asked is the one the keys lie in, read from the keys: a ws that carries the first
    // part of a dotted namespace, or no ws with a namespace that starts `w.<ws>.`, builds the same
    // keys (secaudit2026oct26, mcp-workspace:delete-fence-ws-from-input). Each key is read, since an
    // id may carry dots too.
    const byWs = new Map<string, string[]>();
    // The keys outside any workspace: the organism's own records, under no ws.
    const flat: string[] = [];
    for (const key of ids.map(x => `${root}.${namespace}.${x}`)) {
        const inWs = workspaceOfKey(key)?.ws;
        if (inWs) byWs.set(inWs, [...(byWs.get(inWs) ?? []), key]);
        else flat.push(key);
    }
    for (const [fenceWs, keys] of byWs) {
        const fenced = await fencedOpRefusal(deps, caller, organismId, fenceWs, { keys });
        if (fenced) return fenced;
    }
    // Removing a workspace record is a write: the workspace's creator, an organism manager, or a
    // member holding the creator's contributor role (services/place/namespace-access.ts), the rule
    // a draft write and DELETE /v1/memory/:key ask. Asked once per workspace, with a real key of it.
    // Organism membership alone let a member whose role was revoked, or a viewer, delete here.
    for (const keys of byWs.values()) {
        const denied = await checkOrganismNamespaceAccess({ storage, config },
            { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes, extension: caller.extension }, keys[0], 'write');
        if (denied) {
            return refuse(denied.status, denied.code, denied.code === 'CONSENT_REQUIRED'
                ? 'You do not hold the contributor role in this workspace, so you cannot delete its records. Request it with aimeat_workspace_access(action:"request") and wait for the workspace\'s creator to approve.'
                : denied.message, denied.details);
        }
    }
    // An organism record outside any workspace is decided by the same rule, per key, because the rule
    // reads the key there (the meta and member namespaces, the member's own contribution consent).
    // Until 2026-12-13 nothing past membership was asked for these keys, so a caller the rule refuses
    // removed its family's rows where DELETE /v1/memory/:key refused it (F-66d82399a6).
    for (const key of flat) {
        const denied = await checkOrganismNamespaceAccess({ storage, config },
            { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes, extension: caller.extension }, key, 'write');
        if (denied) return refuse(denied.status, denied.code, denied.message, denied.details);
    }

    // Append-only guard ONCE (per-namespace policy): a create_only namespace refuses record deletion
    // on every path, so existing events can never be erased. If it is append-only, refuse the batch.
    const guard = await checkDeleteGuard(`${root}.${namespace}.${ids[0]}.latest`, storage);
    if (!guard.valid) {
        return refuse(409, 'WRITE_CONFLICT', guard.errors?.[0]?.message ?? 'namespace is append-only', { violations: guard.errors });
    }
    // A key's role suffix must be the RECORD itself (bare), its .draft/.latest, or a .version.N, never
    // a sibling instance (`${base}0`) or an unrelated child. Mirrors object_delete's per-row guard.
    const roleOk = (base: string, key: string): boolean => {
        const role = key === base ? '' : key.slice(base.length + 1);
        return role === '' || role === 'draft' || role === 'latest' || /^version\.\d+$/.test(role);
    };

    // `base` is the record's own address, which the owner's notice names.
    const refs: { ownerGaii: string; key: string; base: string }[] = [];
    const deleted: { id: string; keys: number }[] = [];
    const failed: { id: string; reason: string }[] = [];
    // ONE value-free (ownerGaii, key) scan of the namespace: the delete needs only addresses. Read
    // before the team gate, so the gate asks a lead only about the ids that have rows to delete, and
    // none at all when no id has: an approval of a delete that removes nothing asks a person about
    // nothing. The same read decides what is deleted, so an id the gate was not asked about is never removed.
    const nsPrefix = `${root}.${namespace}.`;
    const nsKeys = await storage.listMemoryKeysByPrefix(nsPrefix);
    const done = new Set<string>();
    // A copy the organism holds belongs to no member (its writer's account was erased, or the writer
    // left): an organism owner or admin, or the workspace's creator, removes it.
    const placeManager = await managesPlaceHeld(storage, organismId, ws, caller.ownerName);
    for (const rid of ids) {
        if (done.has(rid)) continue;
        done.add(rid);
        const base = `${root}.${namespace}.${rid}`;
        const family = nsKeys.filter(r =>
            (r.key === base || r.key.startsWith(`${base}.`)) && roleOk(base, r.key)
            && (r.ownerGaii === callerId || isSameOwner(r.ownerGaii, callerId)
                || (placeManager && isOrganismNamespace(r.ownerGaii, organismId))));
        if (family.length === 0) { failed.push({ id: rid, reason: 'nothing to delete (or not owned by you)' }); continue; }
        for (const r of family) refs.push({ ownerGaii: r.ownerGaii, key: r.key, base });
        deleted.push({ id: rid, keys: family.length });
    }
    // An AI's delete in a team's workspaces waits for a lead (services/team-record/action-gate.ts, T7).
    const held = deleted.length ? await teamDeleteGate(deps, caller, deleted.map(d => `${root}.${namespace}.${d.id}`)) : null;
    if (held) return refuse(held.status, held.code, held.message, held.details);

    // An agent that removes what it may not read tells the owner, once for the batch
    // (services/classification/unread-delete.ts). An extension's delete is the extension's own work.
    const reader = caller.extension ? null
        : readerForCaller(deps, { gaii: callerId, owner: caller.ownerName, roles: caller.roles, ...(caller.scopes ? { scopes: [...caller.scopes] } : {}) });
    const unread = await unreadBy(reader, refs.map(r => recordItem(r, r.base)));
    let removed = 0;
    const since = new Date().toISOString();
    if (refs.length) {
        removed = await storage.bulkBinMemory(refs, callerId);
    }
    if (removed > 0) {
        const mine = !unread.length || removed === refs.length ? unread
            : removedOf(unread, await binnedByThis(storage, unread, nsPrefix, callerId, since));
        await tellOwnerOfUnreadDelete(deps, reader, mine);
        // What each record's delete takes with it, as the single delete does (afterRecordsGone).
        await afterRecordsGone(deps, { principal: caller.principal, owner: caller.ownerName, roles: caller.roles, scopes: caller.scopes },
            { orgId: organismId, ws, namespace, ids: deleted.map(d => d.id) });
        emitChange('organisms');
        if (ws) {
            // A published copy that went names its key, so a stream following the workspace's public
            // share hears that a record it could read is gone (ChangeEvent.publishedKey).
            const published = refs.filter(r => r.key.endsWith('.latest')).map(r => r.key);
            if (published.length) for (const key of published) emitWorkspaceChange(organismId, ws, key);
            else emitWorkspaceChange(organismId, ws);
        }
        void updateOrganismStructure(storage, config, organismId, { event: `deleted ${deleted.length} record(s) in ${namespace}`, actor: callerId })
            .catch(err => { logger.warn('deleteRecordsBatchOp: timeline best-effort', { error: String(err) }); });
    }
    return { ok: true, data: { deleted, failed, rows_removed: removed } };
}

/** One page of a holder's bin. */
const BIN_PAGE = 1000;

/**
 * Which records of these holders this delete put in the bin, asked only when it removed fewer than it
 * named: another request removed some in between, and the storage says how many went, not which. The bin
 * names who deleted a record and when. A read that fails is logged and answers none.
 */
async function binnedByThis(
    storage: WorkspaceOpsDeps['storage'], items: readonly UnreadItem[], prefix: string, callerId: string, since: string,
): Promise<{ ownerGaii: string; key: string }[]> {
    const out: { ownerGaii: string; key: string }[] = [];
    try {
        for (const holder of new Set(items.map(i => i.holder))) {
            if (!holder) continue;
            for (let skip = 0; ; skip += BIN_PAGE) {
                const page = await storage.listBinnedMemory(holder, { prefix, limit: BIN_PAGE, skip });
                for (const r of page) if (r.deletedBy === callerId && r.deletedAt >= since) out.push({ ownerGaii: holder, key: r.key });
                if (page.length < BIN_PAGE) break;
            }
        }
    } catch (err) {
        logger.warn('deleteRecordsBatchOp: could not tell which records went, so the owner is not told', { error: String(err) });
        return [];
    }
    return out;
}

/**
 * What a workspace record's delete takes with it, once its rows are gone: the shared fingerprint and
 * the content risk marks of a document whose last published copy went (services/workspace/write.ts
 * dropDeletedDocumentMarks; "a deleted item takes its marks with it", services/content-risk/risk-keys.ts),
 * and the document's id in its space's section index when no copy of it is left under anyone
 * (services/workspace/member-changes.ts unfileDeletedDocument). One function for the batch delete and
 * aimeat_workspace_object_delete: the batch delete removed the rows and left all three, so the
 * workspace's lead kept seeing a marked item that no longer existed (coherence review 2026-12-13, C7).
 * Housekeeping after a delete that already happened: never throws.
 */
export async function afterRecordsGone(
    deps: WorkspaceOpsDeps, caller: ChangeCaller,
    args: { orgId: string; ws: string | undefined; namespace: string; ids: string[] },
): Promise<void> {
    const { orgId, ws, namespace, ids } = args;
    if (!ws || ids.length === 0) return;
    try {
        await dropDeletedDocumentMarks(deps.storage, deps.config.nodeId, ids.map(id => `${rootOf(orgId, ws)}.${namespace}.${id}`));
        // Only a document space has a section index; a records space is left at once.
        const doc = await resolveDocumentSpace({ storage: deps.storage, config: deps.config }, orgId, ws, namespace);
        if (isRefusal(doc)) return;
        for (const docId of ids) await unfileDeletedDocument({ storage: deps.storage, config: deps.config }, caller, { orgId, ws, namespace, docId });
    } catch (err) {
        logger.warn('afterRecordsGone: the delete stands, a mark or an index entry may stay', { error: String(err) });
    }
}

/**
 * afterRecordsGone for one deleted memory key, for the doors that delete a key and not a record
 * (DELETE /v1/memory/:key and aimeat_memory_delete, services/memory-bin/bin.ts deleteMemoryRecord). A key
 * that is no copy of a workspace document (place/shared-profile-key.ts workspaceDocCopyOfKey) is
 * left alone. The manifest names the space and the id; a key in no declared space has no fingerprint
 * or filing, and only its marks go. Never throws.
 */
export async function afterDocumentKeyGone(deps: WorkspaceOpsDeps, caller: ChangeCaller, key: string): Promise<void> {
    const at = workspaceDocCopyOfKey(key);
    if (!at) return;
    try {
        const root = rootOf(at.organismId, at.ws);
        const manifest = await readWorkspaceManifest(deps.storage, at.organismId, at.ws, deps.config.nodeId);
        const namespaces = (manifest?.objectTypes ?? []).flatMap(o => (typeof o?.namespace === 'string' && o.namespace ? [o.namespace] : []));
        const inst = instanceFromKey(root, namespaces, key);
        if (inst) {
            await afterRecordsGone(deps, caller, { orgId: at.organismId, ws: at.ws, namespace: inst.namespace, ids: [inst.instance] });
            return;
        }
        await dropDeletedDocumentMarks(deps.storage, deps.config.nodeId, [`${root}.${at.rest}`]);
    } catch (err) {
        logger.warn('afterDocumentKeyGone: the delete stands, a mark or an index entry may stay', { key, error: String(err) });
    }
}

/**
 * The reverse of afterDocumentKeyGone's filing, for a copy of a workspace document restored from the
 * bin (POST /v1/memory/:key/restore and aimeat_memory_restore, services/memory-bin/bin.ts
 * restoreMemoryRecord): the document goes back into its space's section index at the place its delete
 * took it out of (member-changes.ts refileRestoredDocument). The shared fingerprint is not put back:
 * the next inspection makes it again. A key that is no document copy, or lies in no declared space,
 * is left alone. Never throws.
 */
export async function afterDocumentKeyBack(deps: WorkspaceOpsDeps, caller: ChangeCaller, key: string): Promise<void> {
    const at = workspaceDocCopyOfKey(key);
    if (!at) return;
    try {
        const manifest = await readWorkspaceManifest(deps.storage, at.organismId, at.ws, deps.config.nodeId);
        const namespaces = (manifest?.objectTypes ?? []).flatMap(o => (typeof o?.namespace === 'string' && o.namespace ? [o.namespace] : []));
        const inst = instanceFromKey(rootOf(at.organismId, at.ws), namespaces, key);
        if (!inst) return;
        await refileRestoredDocument({ storage: deps.storage, config: deps.config }, caller,
            { orgId: at.organismId, ws: at.ws, namespace: inst.namespace, docId: inst.instance });
    } catch (err) {
        logger.warn('afterDocumentKeyBack: the restore stands, the document may be in no section', { key, error: String(err) });
    }
}
