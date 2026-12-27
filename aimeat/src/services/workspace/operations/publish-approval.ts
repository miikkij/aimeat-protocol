/**
 * @file src/services/workspace/operations/publish-approval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approval the organism's publish review gate (`gates.publish` in the organism
 *   config) files for one workspace publish. POST /v1/organisms/:id/publish (routes/organisms/gates.ts)
 *   and the node MCP tool aimeat_workspace_publish (services/workspace/tool-ops.ts publishWorkspaceOp
 *   with `onGate: 'ask'`) both file it here, so the approval an agent gets over MCP is the one the REST
 *   route files: the same approver role, risk, prompt, draft binding and note, and approving it runs
 *   the same publish (the approval resolution route, action `publish`).
 *
 *   A space the workspace manifest does not declare is refused before anything is filed: approving it
 *   could only end in the same refusal, after a person had spent the review on it.
 *
 *   `reusePending` is the MCP tool's retry safety: a pending publish approval the same actor filed for
 *   the same record and the same draft is answered instead of a second one. A rewritten draft is a new
 *   ask, because the earlier approval would publish nothing (DRAFT_CHANGED). The REST route files one
 *   approval per call, as it always has.
 * @structure PublishGateConfig · publishGateOf · filePublishApproval
 * @usage
 *   const gate = publishGateOf(cfg);
 *   if (gate) { const filed = await filePublishApproval(storage, { organismId, ws, namespace, instance, actor, ... }, gate); }
 * @version-history
 *   2026-12-25 — The note of a repeated call is written only on the approval that still waits as it was
 *     read (security review portion 59, F-cb62d9abe3).
 *   2026-12-14 — Initial: the approval-filing block of POST /v1/organisms/:id/publish moved here, and
 *     the node MCP tool aimeat_workspace_publish files the same approval with the gate on.
 */
import { v4 as uuidv4 } from 'uuid';
import type { Storage, PendingApprovalRecord } from '../../../storage/interface.js';
import { emitChange } from '../../event-bus.js';
import { readPublishSpace, type UndeclaredSpaceRefusal } from '../../place/undeclared-space.js';
import { readDraftBinding, draftBindingOf, sameDraftBinding } from '../../place/draft-binding.js';

/** How many times a repeated call reads the waiting approval again before it files one of its own. */
const REUSE_ATTEMPTS = 5;

/** The publish review gate as the organism config holds it. */
export interface PublishGateConfig { enabled?: boolean; approverRole?: string }

/** The publish review gate when the organism config turns it on, else null. */
export function publishGateOf(cfg: unknown): PublishGateConfig | null {
    const pg = (cfg as { gates?: { publish?: PublishGateConfig } } | null | undefined)?.gates?.publish;
    return pg?.enabled === true ? pg : null;
}

export interface FilePublishApprovalArgs {
    organismId: string;
    /** The workspace; absent for the flat organism namespace. */
    ws?: string;
    namespace: string;
    instance: string;
    /** Who asks to publish: the session's resolved identity (an agent GAII or the owner's GHII). */
    actor: string;
    expectedVersion: number | null;
    /** The requester's note to the approver, already checked (cleanApprovalNote). */
    note?: string;
    /** Answer a pending approval of the same actor, record and draft instead of filing another. */
    reusePending?: boolean;
}

export type FilePublishApprovalResult =
    | { ok: true; approval: PendingApprovalRecord; reused: boolean }
    | { ok: false; refusal: UndeclaredSpaceRefusal };

/** File the publish review gate's approval for one draft, or answer the undeclared-space refusal. */
export async function filePublishApproval(
    storage: Storage, args: FilePublishApprovalArgs, gate: PublishGateConfig,
): Promise<FilePublishApprovalResult> {
    const { organismId, ws, namespace, instance } = args;
    const { refusal } = await readPublishSpace(storage, organismId, ws, namespace);
    if (refusal) return { ok: false, refusal };
    // The draft the approver is asked about: the approval publishes it and no later one (F-9d2fa4f7f9).
    const draft = await readDraftBinding(storage, `${ws ? `organism.${organismId}.w.${ws}` : `organism.${organismId}`}.${namespace}.${instance}`);
    // Read again when the approval changed between the read and the note: one that somebody decided in
    // between keeps its decision, and the search then finds none that waits.
    for (let attempt = 0; args.reusePending && attempt < REUSE_ATTEMPTS; attempt++) {
        const same = (await storage.listPendingApprovals(organismId, { status: 'pending' })).find(a => {
            const p = a.arguments as Record<string, unknown> | undefined;
            if (a.status !== 'pending' || a.action !== 'publish' || a.actor !== args.actor) return false;
            if (p?.namespace !== namespace || p?.instance !== instance || (p?.ws ?? undefined) !== ws) return false;
            const bound = draftBindingOf(p?.draft);
            return bound && draft ? sameDraftBinding(bound, draft) : !bound && !draft;
        });
        if (!same) break;
        // A note sent with the repeated call replaces the earlier one, as a held act's note does.
        if (args.note && (same.arguments as Record<string, unknown> | undefined)?.note !== args.note) {
            const updated = await storage.updatePendingApproval(same.id,
                { arguments: { ...same.arguments, note: args.note }, updatedAt: new Date().toISOString() },
                { status: 'pending', arguments: same.arguments });
            if (!updated) continue;
            emitChange('organisms');
            return { ok: true, approval: updated, reused: true };
        }
        return { ok: true, approval: same, reused: true };
    }
    const approverRole = ['owner', 'admin', 'member'].includes(gate.approverRole as string) ? gate.approverRole! : 'owner';
    const now = new Date().toISOString();
    const record: PendingApprovalRecord = {
        id: uuidv4(), organismId, actor: args.actor, action: 'publish',
        arguments: { namespace, instance, ws, expected_version: args.expectedVersion, ...(draft ? { draft } : {}), ...(args.note ? { note: args.note } : {}) }, risk: 'medium',
        approverRole: approverRole as PendingApprovalRecord['approverRole'],
        prompt: `Publish ${namespace}.${instance}?`, status: 'pending', createdAt: now, updatedAt: now,
    };
    await storage.createPendingApproval(record);
    emitChange('organisms');
    return { ok: true, approval: record, reused: false };
}
